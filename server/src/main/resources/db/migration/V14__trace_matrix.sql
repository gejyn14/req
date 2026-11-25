-- The 요구사항추적표 reads every GOAL_REQ, REFINES, REQ_ITEM and TESTS link of one project. link had indexes on its two
-- ends only, so that read scanned every project's links. Covering, so the read touches only the index.
create index link_project on link (project_id, link_type) include (from_id, to_id);
