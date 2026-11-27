-- What a change did, kept with what it caused (D1, F11): an 영향확인 flag and a bell note say what their source's change
-- was ("C0 길이: 없음 → 20"), written when the change is made, so folding or thinning history later loses nothing.
-- A summary is {"lines": [{key, what, from, to, blocks}], "more": n} (req.change.Summary); null for none.
-- A flag keeps its summary by the summary's hash: the flags of one source mostly keep the same one, and a source may flag
-- thousands, so each summary is stored once (impact_summary) and an 영향확인 pass folds each kept one once
-- (ImpactRepository.PROPAGATE). Summaries no flag keeps go when their source next changes.
create table impact_summary (
  rev bigint primary key,                       -- hashtextextended(summary::text, 0)
  source_id bigint not null references item on delete cascade,
  summary jsonb not null,
  said int not null,                            -- its lines and 'more': the flag that tells the most has the largest
  kind text);                                   -- the source's type and the fields its lines name ("TABLE:fields.length"):
                                                -- "같은 내용 모두 확인" confirms a person's open rows of one kind at once
create index impact_summary_source on impact_summary (source_id);
alter table impact_flag add column summary_rev bigint;
alter table notification add column summary jsonb;

-- How many versions of the item a history row stands for: one, or the count of one person's edits of one field that
-- W2c folds into it. 이 시점 보기 counts versions back by them (HistoryService.asOf).
alter table item_history add column edits int not null default 1;

-- Folds the lines of {@code more} into {@code acc}: a line of a key already there keeps its first 'from' and takes the
-- later 'what' and 'to' (and the larger 'blocks'); a line back at its 'from' goes; a new key goes last. Past 50 lines
-- the rest are counted in 'more': 50 keeps a 테이블's columns, changed again and again, counted once each. Set-based,
-- not a loop over the lines: an 영향확인 pass folds it for every flag that kept a different summary.
create function change_summary(acc jsonb, more jsonb) returns jsonb language sql immutable parallel safe as $$
  select case when more is null then acc else (
    with line(e, ord) as (
      select a.e, a.ord from jsonb_array_elements(coalesce(acc->'lines', '[]'::jsonb)) with ordinality a(e, ord)
      union all
      select m.e, 1000000 + m.ord from jsonb_array_elements(coalesce(more->'lines', '[]'::jsonb)) with ordinality m(e, ord)),
    per_key as (
      select min(ord) as ord, (array_agg(e->'from' order by ord))[1] as first_from, (array_agg(e order by ord desc))[1] as last,
        max((e->>'blocks')::int) as blocks
      from line group by e->>'key'),
    kept as (
      select jsonb_strip_nulls(last || jsonb_build_object('from', first_from, 'blocks', blocks)) as e, row_number() over (order by ord) as n
      from per_key
      where not coalesce(jsonb_typeof(first_from) = 'string' and first_from = last->'to', false))
    select jsonb_build_object(
      'lines', coalesce((select jsonb_agg(e order by n) from kept where n <= 50), '[]'::jsonb),
      'more', coalesce((acc->>'more')::int, 0) + coalesce((more->>'more')::int, 0) + (select count(*) from kept where n > 50)::int)
  ) end
$$;
