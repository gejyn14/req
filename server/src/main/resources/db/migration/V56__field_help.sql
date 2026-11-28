-- 칸 설명 (help text): one short caption per template field, shown under the input when writing and in 상세, and behind a ? in the
-- list header. Null: none. Carried by 다른 업무에서 복사 and by a project copy.
alter table template_field add column help text check (help is null or char_length(help) <= 200);
