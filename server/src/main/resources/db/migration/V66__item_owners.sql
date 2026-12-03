-- 담당자 여러 명 (2026-12-03). owner_ids holds every 담당자 of an item in the order they were named. owner_id becomes the
-- first of them, kept by the database, for the reads that still name one; nothing writes it any more.
alter table item add column owner_ids bigint[] not null default '{}';
update item set owner_ids = array[owner_id] where owner_id is not null;
drop index item_owner;
alter table item drop column owner_id;
alter table item add column owner_id bigint generated always as (owner_ids[1]) stored;
create index item_owner on item (owner_id) where owner_id is not null and deleted_at is null;
create index item_owners on item using gin (owner_ids) where deleted_at is null;

-- A 기준선 keeps every 담당자 too.
alter table baseline_item add column owner_ids bigint[] not null default '{}';
update baseline_item set owner_ids = array[owner_id] where owner_id is not null;
alter table baseline_item drop column owner_id;
alter table baseline_item add column owner_id bigint generated always as (owner_ids[1]) stored;
