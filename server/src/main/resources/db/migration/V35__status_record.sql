-- The 현황's numbers per 업무 (req.status.StatusNumbers) as they were: once a night, and at the moment each 기준선 is
-- taken. History cannot be made later, so it is kept from the first day.
create table status_record (
  id bigint generated always as identity primary key,
  project_id bigint not null references project,
  -- the Seoul day the numbers were read on
  day date not null,
  -- null: the night's record
  baseline_id bigint unique references baseline on delete cascade,
  taken_at timestamptz not null,
  numbers jsonb not null);
create unique index status_record_night on status_record (project_id, day) where baseline_id is null;
