-- V10__import_mappings.sql
create table import_mapping (id bigint generated always as identity primary key, project_id bigint not null references project,
  item_type text not null, name text not null, header_signature text not null, config jsonb not null,
  created_by bigint not null references app_user, updated_at timestamptz not null default now(), unique (project_id, item_type, name));
