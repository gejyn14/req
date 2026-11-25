-- V12__short_search.sql
-- A one- or two-character search (SearchRepository.shortItems) takes the exact code, then the codes that start with the
-- text, then the rest of the project's live items in code order, each cut at what the limit still needs: before, it
-- read and sorted every live item of the project (50,000 items beside another 50,000: 105 ms; now 2.8 ms).
-- Not partial: the planner reads its statistics of lower(code) only from an index that holds every row, and needs them
-- to tell a prefix most codes share (a walk in code order) from one few do (a probe here).
create index item_project_lower_code on item (project_id, lower(code) text_pattern_ops);
create index item_project_code on item (project_id, code) where deleted_at is null;
