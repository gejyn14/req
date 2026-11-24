create table link (id bigint generated always as identity primary key, project_id bigint not null references project, link_type text not null,
  from_id bigint not null references item, to_id bigint not null references item, attrs jsonb not null default '{}',
  created_by bigint not null references app_user, created_at timestamptz not null default now(), unique (link_type, from_id, to_id));
create index link_from on link (from_id);
create index link_to on link (to_id);
