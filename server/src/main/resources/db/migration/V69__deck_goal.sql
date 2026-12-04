-- 기획서 under a 추진 과제 (2026-12-04): a 과제 has any number of 기획서, a 기획서 at most one 과제. A 기획서 stays in its
-- 업무, which says who may upload to it.
alter table deck add column goal_id bigint references item (id);
create index deck_goal on deck (goal_id) where goal_id is not null and deleted_at is null;
