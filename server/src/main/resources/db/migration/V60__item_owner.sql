-- 소속: the 화면 or 업무 규칙 a 현업 or BA 요구사항 is written under. A BA 요구사항 with one is numbered under it
-- (owner_seq, shown as {owner code}-{seq}); owner_part_id pins one 화면 IO 항목 of a 화면 owner. req.item.BatchRun checks them.
alter table item add column owner_item_id bigint references item, add column owner_seq int, add column owner_part_id bigint references item;
create index item_owner_item on item (owner_item_id) where owner_item_id is not null;
create index item_owner_part on item (owner_part_id) where owner_part_id is not null;

-- 이력's EVENT row when a 명세's alias changes with its 소속: the old alias and the new, so the old one is kept.
alter table item_history drop constraint item_history_event_field;
alter table item_history add constraint item_history_event_field
  check (op <> 'EVENT' or field in ('round','answer','impact','not_applicable','review','proposal','rollup','alias')) not valid;
