-- 다른 업무에서 복사 (F45): one row per copy that changed something; changes holds what it did, per item type, for undo.
create table template_copy (
    id bigint generated always as identity primary key,
    project_id bigint not null references project,
    from_biz bigint not null references biz,
    to_biz bigint not null references biz,
    changes jsonb not null,
    copied_by bigint not null references app_user,
    copied_at timestamptz not null,
    undone_by bigint references app_user,
    undone_at timestamptz
);

create index template_copy_to on template_copy (to_biz, id desc);
