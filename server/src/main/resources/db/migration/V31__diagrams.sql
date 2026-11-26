-- 논리 ERD and 물리 ERD (P4a): a diagram is a view over the 엔터티 or 테이블 list and stores positions only, never items
-- or links. A diagram without a name is the 업무 view: every live item of its type in its 업무, made when first opened.
-- A named diagram (a 주제 영역) shows the items placed in it, from any 업무; its 업무 says who may arrange it.
-- version: raised by every write of the diagram's nodes, and stamped on the nodes written, so a client merges pushes
-- that arrive out of order by node.
create table diagram (
  id bigint generated always as identity primary key,
  project_id bigint not null references project,
  item_type text not null check (item_type in ('ENTITY', 'TABLE')),
  biz_id bigint references biz,
  name text,
  version bigint not null default 0,
  created_by bigint not null references app_user,
  created_at timestamptz not null default now(),
  check (name is not null or biz_id is not null));
create unique index diagram_biz_view on diagram (project_id, item_type, biz_id) where name is null;
create index diagram_project on diagram (project_id, item_type);

-- Where an item sits in a diagram. hidden: taken off this diagram (the item stays in its list); a 업무 view keeps the
-- row so the item does not come back, and both kinds keep its place for when it is put back.
create table diagram_node (
  diagram_id bigint not null references diagram on delete cascade,
  item_id bigint not null references item,
  x double precision not null,
  y double precision not null,
  hidden boolean not null default false,
  version bigint not null,
  primary key (diagram_id, item_id));
create index diagram_node_item on diagram_node (item_id);
