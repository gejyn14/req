-- 해당 없음: an item that needs no requirement, set aside from the 추적표's 요구사항 없는 신규 항목 by a BA of its 업무 or
-- an ADMIN, with why. No row is the usual rule; undo deletes the row. Each set and undo is also an item_history EVENT.
create table not_applicable (
    item_id bigint primary key references item (id) on delete cascade,
    project_id bigint not null references project (id),
    reason text not null check (length(reason) between 1 and 200),
    set_by bigint not null references app_user (id),
    set_at timestamptz not null
);

create index not_applicable_project on not_applicable (project_id);

-- Every existing row passed the narrower check it replaces, so not valid skips a scan of the whole history.
alter table item_history drop constraint item_history_event_field;
alter table item_history add constraint item_history_event_field check (op <> 'EVENT' or field in ('round','answer','impact','not_applicable')) not valid;
