-- The lists a project does not use (a pilot without 단위테스트, say): left out of the menu. Item type codes.
alter table project add column hidden_types text[] not null default '{}';
