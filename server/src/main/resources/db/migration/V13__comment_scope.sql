-- V13__comment_scope.sql
-- A list's open-thread counts and a comment search read only the project's rows. Before, a thread knew its project but
-- not its list, and a comment neither: the counts scanned every project's items (67 ms with ten projects of 50,000)
-- and a short comment search walked every project's comments newest first (111 ms).
--
-- A thread copies its item's project and type, a comment its thread's project, when it is written. An item never
-- changes project or type, and nothing moves a thread or a comment, so the copies cannot go stale. Triggers make the
-- copy, so every writer gets it (the service, imports, SQL in tests); a value the writer gave is replaced.
alter table comment_thread add column item_type text;
update comment_thread t set item_type = i.item_type from item i where i.id = t.item_id;
alter table comment_thread alter column item_type set not null;

alter table comment add column project_id bigint references project;
update comment c set project_id = t.project_id from comment_thread t where t.id = c.thread_id;
alter table comment alter column project_id set not null;

create function comment_thread_scope() returns trigger language plpgsql as $$
begin
  select i.project_id, i.item_type into new.project_id, new.item_type from item i where i.id = new.item_id;
  return new;
end $$;
create trigger comment_thread_scope before insert or update of item_id on comment_thread
  for each row execute function comment_thread_scope();

create function comment_scope() returns trigger language plpgsql as $$
begin
  select t.project_id into new.project_id from comment_thread t where t.id = new.thread_id;
  return new;
end $$;
create trigger comment_scope before insert or update of thread_id on comment
  for each row execute function comment_scope();

-- The open threads of a list (CommentRepository.OPEN_COUNTS_SQL): was by item alone. One item's threads still come
-- from comment_thread_item.
drop index comment_thread_open;
create index comment_thread_open on comment_thread (project_id, item_type, item_id) where resolved_at is null;
-- A project's live comments newest first: a search that most comments match takes the first ones in this order
-- (SearchRepository.commentSql).
create index comment_project on comment (project_id, id) where deleted_at is null;
