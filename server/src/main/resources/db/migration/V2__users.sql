create table app_user (
  id bigint generated always as identity primary key,
  login text not null unique,
  display_name text not null,
  department text not null default '',
  password_hash text not null,
  role text not null check (role in ('ADMIN','BA','DEV','BUSINESS','VIEWER')),
  active boolean not null default true,
  must_change_password boolean not null default true,
  failed_logins int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now());
create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id bigint references app_user, login text, action text not null, detail jsonb not null default '{}', ip text);
