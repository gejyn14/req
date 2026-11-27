-- "같은 내용 모두 확인" confirms the same change, not every change of the same fields (D1 concern 2): TABLE:fields.length
-- put every 테이블's 길이 change in one kind, so confirming 20 cleared an unrelated 8. A summary's kind is now its
-- source's type and a hash of its lines' fields (without the child id) with their before and after values. A summary
-- with a line that has no values to compare (a 문서's blocks, a rich text, a delete) or lines past the 50 it keeps has
-- no kind: it is confirmed by itself.
create function impact_kind(source_type text, summary jsonb) returns text language sql immutable parallel safe as $$
  select case
    when coalesce((summary->>'more')::int, 0) > 0 or coalesce(jsonb_array_length(summary->'lines'), 0) = 0
      or exists (select 1 from jsonb_array_elements(summary->'lines') l where l->>'to' is null or l->>'blocks' is not null)
    then null
    else source_type || ':' || md5((
      select string_agg(d.k, ',' order by d.k)
      from (select distinct jsonb_build_array(coalesce(substring(l->>'key' from '^[0-9]+:(.+)$'), l->>'key'), l->'from', l->'to')::text k
            from jsonb_array_elements(summary->'lines') l) d))
  end
$$;

update impact_summary m set kind = impact_kind(i.item_type, m.summary) from item i where i.id = m.source_id;
