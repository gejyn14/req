create table template (id bigint generated always as identity primary key, project_id bigint not null references project, item_type text not null,
  statuses jsonb not null default '[]', version int not null default 1, unique (project_id, item_type));
create table template_field (id bigint generated always as identity primary key, template_id bigint not null references template,
  biz_id bigint references biz,                 -- null = project-wide; set = added by that 업무
  key text not null, label text not null, field_type text not null, options jsonb not null default '{}',
  required boolean not null default false, sort_key text collate "C" not null, deleted_at timestamptz, unique (template_id, key));
create table template_hidden (template_id bigint not null references template, biz_id bigint not null references biz, field_key text not null,
  primary key (template_id, biz_id, field_key));
