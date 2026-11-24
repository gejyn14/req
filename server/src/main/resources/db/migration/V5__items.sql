create table item (
  id bigint generated always as identity primary key, project_id bigint not null references project, item_type text not null,
  code text not null, name text not null default '', biz_id bigint references biz, system_id bigint references current_system,
  origin text not null default 'CURRENT' check (origin in ('CURRENT','NEW')), owner_id bigint references app_user,
  status text not null default '', parent_id bigint references item, sort_key text collate "C" not null,
  fields jsonb not null default '{}', search_text text not null default '', version bigint not null default 1,
  created_by bigint not null references app_user, created_at timestamptz not null default now(),
  updated_by bigint not null references app_user, updated_at timestamptz not null default now(), deleted_at timestamptz);
create unique index item_code_top on item (project_id, item_type, code) where parent_id is null and deleted_at is null;
create unique index item_code_child on item (parent_id, code) where parent_id is not null and deleted_at is null;
create index item_list on item (project_id, item_type, sort_key) where deleted_at is null;
create index item_parent on item (parent_id) where parent_id is not null;
create index item_search on item using gin (search_text gin_trgm_ops);
create table code_seq (project_id bigint not null, item_type text not null, next_value bigint not null, primary key (project_id, item_type));
create table item_history (
  id bigint generated always as identity primary key, item_id bigint not null references item, batch_id uuid not null,
  changed_by bigint not null references app_user, changed_at timestamptz not null default now(),
  op text not null check (op in ('CREATE','UPDATE','DELETE','RESTORE','MOVE')), field text, old_value jsonb, new_value jsonb);
create index item_history_item on item_history (item_id, id);
