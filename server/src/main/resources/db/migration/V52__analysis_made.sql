-- The user's ruling of 2026-11-28: a rerun of a 현행 분석 shows what the newer file no longer has as a 삭제 제안 for the
-- BA. Only what an earlier run made is ever proposed: made says the import created the item (or child row). An item a
-- person made and the import later wrote into is never proposed. A deletion waits in proposals as 'delete' (an item or
-- a row) or 'delete:link:<TYPE>:<dir>' (the codes of links the import made that the file no longer names); seen.absent
-- is the run that last found the item gone, so a 삭제 제안 the BA rejected stays rejected until the item comes back.
alter table analysis_item add column made boolean not null default false;

update analysis_item a set made = true
where exists (select 1 from item_history h where h.item_id = a.item_id and h.op = 'CREATE' and h.cause like 'ANALYSIS:%');
