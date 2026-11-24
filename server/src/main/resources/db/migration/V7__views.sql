-- V7__views.sql
create table saved_view (id bigint generated always as identity primary key, project_id bigint not null references project, item_type text not null,
  name text not null, owner_id bigint references app_user, biz_id bigint references biz, config jsonb not null,
  created_by bigint not null references app_user, updated_at timestamptz not null default now(),
  check ((owner_id is null) <> (biz_id is null)));
