-- 화면 HTML's pins: a 요청, 명세 (any requirement) or comment thread placed on a spot of a screen's page. The spot is the
-- element clicked (a CSS selector and where in it), with the page coordinates for when the element is gone, on the
-- version it was placed on.
create table screen_pin (
  id bigint generated always as identity primary key,
  screen_id bigint not null references item,
  item_id bigint references item,
  thread_id bigint references comment_thread,
  html_id bigint not null references screen_html,
  page text not null,
  selector text,
  fx double precision,
  fy double precision,
  x double precision not null,
  y double precision not null,
  created_by bigint not null references app_user,
  created_at timestamptz not null default now(),
  check ((item_id is null) <> (thread_id is null)));
-- One spot per requirement on a screen, and per thread.
create unique index screen_pin_one_item on screen_pin (screen_id, item_id) where item_id is not null;
create unique index screen_pin_one_thread on screen_pin (thread_id) where thread_id is not null;
create index screen_pin_screen on screen_pin (screen_id);
-- The 요청 list's 위치: the pins of the requirements on a page of the list.
create index screen_pin_item on screen_pin (item_id) where item_id is not null;
