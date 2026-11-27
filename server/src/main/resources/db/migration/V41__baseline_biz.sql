-- The 업무 a 기준선 covers (F47): teams freeze their 현행 on different days, so a 기준선 may keep only the 업무 picked
-- when it was taken. Null: every 업무, as every 기준선 before this did. The ids reference nothing, as the copy's do.
alter table baseline add column biz_ids bigint[];
