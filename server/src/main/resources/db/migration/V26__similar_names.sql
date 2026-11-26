-- 비슷한 요구사항 (SearchRepository.similarSql): the 50 live requirements whose names are nearest the one being written,
-- in trigram distance order, then those scored on name and text. Scoring every requirement instead took 110 ms for 2,000
-- of them (docs/perf/phase3.md); ranking only the 50 nearest names left the measured duplicates where they were.
create index item_req_name on item using gist (name gist_trgm_ops) where item_type in ('BIZ_REQ', 'BA_REQ') and deleted_at is null;
