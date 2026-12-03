-- 기획서: the PPT files people already make, kept as they came (원본). Each upload is a version of one 기획서 in a 업무.
-- Each slide's text and where it stands are read at upload, and each slide is drawn once into a picture for the screens
-- and the AI; image and thumb stay null until it is drawn.
create table deck (
  id bigint generated always as identity primary key,
  biz_id bigint not null references biz,
  title text not null,
  created_by bigint not null references app_user,
  created_at timestamptz not null default now(),
  deleted_at timestamptz);
create index deck_biz on deck (biz_id) where deleted_at is null;

create table deck_version (
  id bigint generated always as identity primary key,
  deck_id bigint not null references deck,
  version int not null,
  file_name text not null,
  sha256 text not null references blob_file,
  size bigint not null,
  width int not null,
  height int not null,
  slides int not null,
  uploaded_by bigint not null references app_user,
  uploaded_at timestamptz not null default now(),
  unique (deck_id, version));
create index deck_version_sha on deck_version (sha256);

-- boxes: the slide's text shapes, [{x, y, w, h, text}] in points from the top left.
create table deck_slide (
  version_id bigint not null references deck_version,
  no int not null,
  title text not null,
  body text not null,
  notes text not null,
  boxes jsonb not null,
  hidden boolean not null,
  image text references blob_file,
  thumb text references blob_file,
  failed boolean not null default false,
  primary key (version_id, no));
create index deck_slide_image on deck_slide (image) where image is not null;
create index deck_slide_thumb on deck_slide (thumb) where thumb is not null;
-- The slides still to draw after a restart.
create index deck_slide_todo on deck_slide (version_id) where image is null and not failed;
