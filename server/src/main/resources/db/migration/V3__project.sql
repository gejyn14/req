create table project (id bigint generated always as identity primary key, code text not null unique, name text not null, created_at timestamptz not null default now());
create table biz (id bigint generated always as identity primary key, project_id bigint not null references project, code text not null, name text not null,
  sort_key text collate "C" not null, active boolean not null default true, unique (project_id, code));
create table current_system (id bigint generated always as identity primary key, project_id bigint not null references project, name text not null,
  sort_key text collate "C" not null, unique (project_id, name));
create table user_biz (user_id bigint not null references app_user, biz_id bigint not null references biz, primary key (user_id, biz_id));
