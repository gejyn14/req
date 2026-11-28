-- 문서로 보기's print template, one per project: plain text only (no HTML), and a logo kept as a file of the project.
-- A project without a row prints with the defaults (req.print.PrintTemplateService).
create table print_template (
  project_id bigint primary key references project,
  title_format text not null,
  company text not null default '',
  header text not null default '',
  footer text not null default '',
  logo_id bigint references attachment,
  updated_by bigint not null references app_user,
  updated_at timestamptz not null default now());

-- A file of the project itself (the print template's logo) is on neither an item nor a comment.
alter table attachment drop constraint attachment_check;
alter table attachment add constraint attachment_owner check (num_nonnulls(item_id, comment_id) <= 1);
