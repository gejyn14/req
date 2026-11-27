-- A 기준선 of some 업무 keeps every link with an end among its items (F1), so a trace across 업무 stays in the 기준선 of
-- the team on either end. The other end is not kept as an item, only as the label it had then: these rows. The id
-- references nothing, as the copy's do.
create table baseline_end (
  baseline_id bigint not null references baseline on delete cascade,
  item_id bigint not null,
  item_type text not null, code text not null, name text not null,
  primary key (baseline_id, item_id));
