-- 화면 HTML: each upload of a screen's HTML files (and their CSS, scripts, pictures) is a version. Its files are served
-- under /screen-html/{token}/, a path nobody can guess, because the sandboxed frame that shows them carries no session.
create table screen_html (
  id bigint generated always as identity primary key,
  item_id bigint not null references item,
  version int not null,
  token text not null unique,
  entry text not null,
  uploaded_by bigint not null references app_user,
  uploaded_at timestamptz not null default now(),
  unique (item_id, version));

create table screen_html_file (
  html_id bigint not null references screen_html,
  path text not null,
  sha256 text not null references blob_file,
  content_type text not null,
  size bigint not null,
  primary key (html_id, path));
-- The blob collector's "still referenced" probe.
create index screen_html_file_sha on screen_html_file (sha256);
