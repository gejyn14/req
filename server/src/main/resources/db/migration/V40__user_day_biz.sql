-- The 업무 a person was assigned to on each day they signed in (K4): 사용 현황 counts a day under that day's 업무, so
-- moving someone leaves the days before as they were. A day takes the assignment of its first sign-in. Days before
-- this take today's, as 사용 현황 showed them until now. The ids reference nothing, as a 기준선's do.
alter table user_day add column biz_ids bigint[] not null default '{}';
update user_day d set biz_ids = coalesce((select array_agg(ub.biz_id order by ub.biz_id) from user_biz ub where ub.user_id = d.user_id), '{}');
