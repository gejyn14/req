-- The screens a user gets, for the A/B test: A as before, B with 소속 and 요청/명세. The data is the same for both.
alter table app_user add column ui_variant text not null default 'A' check (ui_variant in ('A', 'B'));

-- 의견 보내기: what the sender came in to do (optional) and the screens they had.
alter table feedback add column purpose text, add column variant text;

-- Page views by Seoul day, user, variant and kind of page (req.usage.PageViews).
create table page_view (
  day date not null,
  user_id bigint not null references app_user,
  variant text not null,
  page text not null,
  count int not null,
  primary key (day, user_id, variant, page));
