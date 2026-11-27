-- 현행 분석 import (A1): a tool outside req analyses the current source and database, req takes in what it wrote, marks
-- it AI 작성 · 검토 전, and a BA of the 업무 reviews it. req makes no AI call; it only reads the tool's file.

-- One upload of a file. INVALID: the check found problems and nothing was written. QUEUED, RUNNING: in the
-- background, phase and done/total say how far. FAILED: stopped part way; payload stays so it resumes. DONE.
create table analysis_run (
  id bigint generated always as identity primary key,
  project_id bigint not null references project on delete cascade,
  user_id bigint not null references app_user,
  file_name text not null,
  -- 현행 분석 <analyzedAt>: the name 이력 and a document's named version give the run
  label text not null,
  state text not null check (state in ('INVALID', 'QUEUED', 'RUNNING', 'DONE', 'FAILED')),
  phase text not null default '',
  total int not null default 0,
  done int not null default 0,
  started_at timestamptz not null,
  finished_at timestamptz,
  summary jsonb,
  problems jsonb,
  error text,
  -- the checked upload, gzip JSON: kept until the run is DONE
  payload bytea);
create index analysis_run_project on analysis_run (project_id, id desc);

-- What the import wrote into one item. A field (an address as the grid names it: name, system, fields.<key>,
-- link:<TYPE>:<dir>) is AI 작성 while the item still holds the value in wrote; a person's edit makes it theirs.
-- seen: the analysis's last value of each field, so a rerun with the same value changes nothing. proposals: new values
-- the import may not write (a person's field, a reviewed item), for the BA to apply or dismiss. doc_seq: the
-- document's head after the import last wrote it; doc_hash: the analysis document last seen.
create table analysis_item (
  item_id bigint primary key references item on delete cascade,
  project_id bigint not null references project on delete cascade,
  item_type text not null,
  run_id bigint not null references analysis_run on delete cascade,
  reviewed_by bigint references app_user,
  reviewed_at timestamptz,
  seen jsonb not null default '{}',
  wrote jsonb not null default '{}',
  proposals jsonb not null default '{}',
  doc_seq bigint,
  doc_hash text);
create index analysis_item_list on analysis_item (project_id, item_type);

-- A whole Yjs state kept beside a document's 버전 기록 under a name: the analysis of a document a person had written
-- in, to compare and restore. It is no link of the update chain, so compaction and thinning never read it.
create table doc_named_version (
  id bigint generated always as identity primary key,
  item_id bigint not null references doc on delete cascade,
  name text not null,
  data bytea not null,
  run_id bigint references analysis_run on delete set null,
  made_by bigint not null references app_user,
  made_at timestamptz not null);
create index doc_named_version_item on doc_named_version (item_id, id);

-- 이력's EVENT rows of a review (검토 완료) and of a proposal dismissed
alter table item_history drop constraint item_history_event_field;
alter table item_history add constraint item_history_event_field
  check (op <> 'EVENT' or field in ('round','answer','impact','not_applicable','review','proposal')) not valid;
