-- 기획서 also keeps Excel files (예외사항, 요건 표). A 기획서 is one kind for all its versions, set by its first file. An
-- Excel version has no slide size (0 by 0) and counts its sheets in slides.
alter table deck add column kind text not null default 'PPTX' check (kind in ('PPTX', 'XLSX'));

-- An Excel version's sheets, read at upload. grid: {widths, cells: [{r, c, v, f, n, s}], merges, styles, hiddenRows,
-- hiddenCols}, 0-based; rows and cols are the used size kept, truncated when the sheet was bigger.
create table deck_sheet (
  version_id bigint not null references deck_version,
  no int not null,
  name text not null,
  hidden boolean not null,
  rows int not null,
  cols int not null,
  truncated boolean not null,
  grid jsonb not null,
  primary key (version_id, no));
