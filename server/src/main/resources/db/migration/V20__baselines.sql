-- 기준선: a frozen copy of a project's live items and links, with the names and templates needed to read them later
-- (req.baseline.BaselineLabels). Item and link ids are kept as they were and reference nothing, so the copy outlives
-- what it copied.
create table baseline (
  id bigint generated always as identity primary key,
  project_id bigint not null references project,
  name text not null,
  created_by bigint not null references app_user,
  created_at timestamptz not null,
  item_count int not null,
  link_count int not null,
  labels jsonb not null,
  unique (project_id, name));
create table baseline_item (
  baseline_id bigint not null references baseline on delete cascade,
  item_id bigint not null,
  item_type text not null, code text not null, name text not null, biz_id bigint, system_id bigint,
  origin text not null, owner_id bigint, status text not null, parent_id bigint,
  sort_key text collate "C" not null, fields jsonb not null, version bigint not null,
  created_by bigint not null, updated_by bigint not null, updated_at timestamptz not null,
  primary key (baseline_id, item_id));
create index baseline_item_list on baseline_item (baseline_id, item_type, sort_key);
create index baseline_item_parent on baseline_item (baseline_id, parent_id) where parent_id is not null;
create table baseline_link (
  baseline_id bigint not null references baseline on delete cascade,
  link_id bigint not null,
  link_type text not null, from_id bigint not null, to_id bigint not null, attrs jsonb not null,
  primary key (baseline_id, link_id));
create index baseline_link_from on baseline_link (baseline_id, from_id);
create index baseline_link_to on baseline_link (baseline_id, to_id);
