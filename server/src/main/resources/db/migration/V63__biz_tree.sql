-- 업무 as a tree (대·중·소 in the screens, no fixed depth): a 업무 with no parent is at the top. Siblings are ordered by
-- sort_key. Who is assigned an 업무, its added and hidden fields and a baseline of it hold for the 업무 under it too.
alter table biz add column parent_id bigint references biz;
create index biz_parent on biz (parent_id) where parent_id is not null;
