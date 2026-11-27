-- A 업무's field a template copy added (F1): the key of the field it copies, the first one when that was itself a copy. The next
-- copy matches by it, so a field renamed on either side since is not added again.
alter table template_field add column copied_from text;
