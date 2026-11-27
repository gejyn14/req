-- What a change did, kept with what it caused (D1, F11): an 영향확인 flag and a bell note say what their source's change
-- was ("C0 길이: 없음 → 20"), written when the change is made, so folding or thinning history later loses nothing.
-- A summary is {"lines": [{key, what, from, to, blocks}], "more": n} (req.change.Summary); null for none.
alter table impact_flag add column summary jsonb;
alter table notification add column summary jsonb;

-- How many versions of the item a history row stands for: one, or the count of one person's edits of one field that
-- W2c folds into it. 이 시점 보기 counts versions back by them (HistoryService.asOf).
alter table item_history add column edits int not null default 1;

-- Folds the lines of {@code more} into {@code acc}, one by one: a line of a key already there keeps its first 'from'
-- and takes the later 'what' and 'to' (and the larger 'blocks'); a line back at its 'from' goes; a new key goes last.
-- Past 20 lines the rest are counted in 'more'. Either side may be null.
create function change_summary(acc jsonb, more jsonb) returns jsonb language plpgsql immutable as $$
declare
  lines jsonb := coalesce(acc->'lines', '[]'::jsonb);
  extra int := coalesce((acc->>'more')::int, 0) + coalesce((more->>'more')::int, 0);
  l jsonb;
  old jsonb;
  at int;
begin
  if more is null then return acc; end if;
  for l in select e from jsonb_array_elements(coalesce(more->'lines', '[]'::jsonb)) e loop
    at := null;
    select t.ord - 1 into at from jsonb_array_elements(lines) with ordinality t(e, ord) where t.e->>'key' = l->>'key' limit 1;
    if at is null then
      lines := lines || jsonb_build_array(l);
    else
      old := lines->at;
      lines := jsonb_set(lines, array[at::text], jsonb_strip_nulls(l || jsonb_build_object(
        'from', old->'from',
        'blocks', case when jsonb_typeof(old->'blocks') = 'number' or jsonb_typeof(l->'blocks') = 'number'
                       then to_jsonb(greatest(coalesce((old->>'blocks')::int, 0), coalesce((l->>'blocks')::int, 0))) end)));
    end if;
  end loop;
  select coalesce(jsonb_agg(t.e order by t.ord), '[]'::jsonb) into lines
  from jsonb_array_elements(lines) with ordinality t(e, ord)
  where not coalesce(jsonb_typeof(t.e->'from') = 'string' and t.e->'from' = t.e->'to', false);
  if jsonb_array_length(lines) > 20 then
    extra := extra + jsonb_array_length(lines) - 20;
    select jsonb_agg(t.e order by t.ord) into lines from jsonb_array_elements(lines) with ordinality t(e, ord) where t.ord <= 20;
  end if;
  return jsonb_build_object('lines', lines, 'more', extra);
end $$;
