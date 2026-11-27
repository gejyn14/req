-- 단계 (B1): the agreed moment a 기준선 stands for, from a short list ADMIN keeps per project. Every project starts with the
-- three of the 신원장 build; the baselines taken before 단계 existed were the 현행.
create table baseline_stage (
  id bigint generated always as identity primary key,
  project_id bigint not null references project,
  name text not null,
  position int not null,
  unique (project_id, name));
insert into baseline_stage (project_id, name, position)
select p.id, s.name, s.position from project p cross join (values ('현행 확정', 1), ('설계 확정', 2), ('개발 착수', 3)) as s (name, position);
alter table baseline add column stage_id bigint references baseline_stage;
update baseline b set stage_id = (select s.id from baseline_stage s where s.project_id = b.project_id and s.name = '현행 확정');
alter table baseline alter column stage_id set not null;
alter table baseline add column document_count int not null default 0;

-- The drawing a readable copy saw (the elements of the Y.Doc's `drawing` map, bottom first), so a comparison can tell
-- whether it changed without reading Yjs. Null: no copy has carried it yet (copies sent before B1).
alter table doc add column drawing jsonb;

-- Each document a 기준선 keeps, as it was when the baseline was taken: the Yjs state is the kept snapshot it named (never
-- thinned while a baseline names it: req.doc.DocThinner) plus the updates after it, copied, up to seq; the readable
-- copy, its markdown and its drawing are copied as they were.
create table baseline_doc (
  baseline_id bigint not null references baseline on delete cascade,
  item_id bigint not null,
  snapshot_id bigint references doc_snapshot,
  seq bigint not null,
  readable jsonb,
  text text not null,
  markdown text not null,
  drawing jsonb,
  readable_seq bigint not null,
  primary key (baseline_id, item_id));
create index baseline_doc_snapshot on baseline_doc (snapshot_id) where snapshot_id is not null;
create table baseline_doc_update (
  baseline_id bigint not null,
  item_id bigint not null,
  seq bigint not null,
  data bytea not null,
  primary key (baseline_id, item_id, seq),
  foreign key (baseline_id, item_id) references baseline_doc on delete cascade);
