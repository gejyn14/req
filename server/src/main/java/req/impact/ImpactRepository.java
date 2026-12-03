package req.impact;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.change.Summary;
import req.impact.ImpactChangedEvent.ItemCount;
import req.link.ItemRef;
import req.item.ItemRepository;
import req.meta.ItemType;
import req.meta.LinkType;

/** The {@code impact_flag} rows: written by the IMPACT lane, cleared by 확인. */
@Repository
class ImpactRepository {

    /** One changed item that may raise flags, with the newest change of it in the pass and what the pass's changes did. */
    record Source(long sourceId, long actorId, Instant at, Summary summary) {

        /** With a later change of the same item: the newer actor and time, and both summaries in order. */
        Source then(Source other) {
            Source older = other.at().isBefore(at) ? other : this;
            Source newer = older == this ? other : this;
            return new Source(sourceId, newer.actorId(), newer.at(), Summary.join(older.summary(), newer.summary()));
        }
    }

    /** The open flags of one owner from one source, and the longest summary among them. */
    record Open(int count, Summary summary) {}

    /** One flag the pass wrote or refreshed, with what the bell (U5) needs: the flagged item's owner, and the source. */
    record Flagged(long itemId, ItemType type, Long parentId, List<Long> ownerIds, long sourceId, long actorId, Instant at) {}

    /** What deciding who may clear an item's flags, and telling its lists, needs. */
    record Target(long projectId, ItemType type, Long parentId, Long bizId, long createdBy, List<Long> ownerIds) {}

    private static final String[] DOWNSTREAM = linkTypes(LinkType.Impact.DOWNSTREAM);
    private static final String[] UPSTREAM = linkTypes(LinkType.Impact.UPSTREAM);

    /**
     * P4a keeps the sources whose change matters: a requirement, or an 산출물 that is 신규 or 변경 (현행 and named by a live BA
     * 요구사항 or IT 요건). The walk takes LinkType.impact() directions from each source, a step to a live item (whose parent, if any,
     * is live) per hop, at most {@code hops} hops; UNION's dedupe cuts cycles. O3: a child reached is flagged and the walk
     * goes on from its parent at the same depth, which is not flagged for it. Never flagged: the source and its children.
     * The upsert keeps the newest (actor, at) per (item, source), so two passes in either order end the same; rows go in
     * key order, as {@link #clear} locks them, so the two never deadlock. A flag that was not open before the statement
     * is recorded in impact_raise, the 주간 보고's 영향확인 발생. A flag's summary takes the pass's: folded once per source and
     * once per summary the open flags of a source kept (they are mostly the same one, and a source may flag thousands),
     * each stored once in impact_summary and kept on the flag by its hash. {@code folded} is materialized, or the upsert
     * would run it again for every flag. Only this lane writes kept summaries, so a row's is the one the statement read.
     * A summary already stored is locked, not skipped: {@link #dropUnkept} leaves a locked row alone, so a 확인 that
     * clears its last flag meanwhile cannot drop it from under the flags this statement points at it.
     */
    private static final String PROPAGATE = """
            with recursive src(source, actor, at, summary, rev) as (
                select s.id, u.actor, u.at, x.summary, hashtextextended(x.summary::text, 0)
                from unnest(?::bigint[], ?::bigint[], ?::timestamptz[], ?::text[]) u(source, actor, at, summary)
                cross join lateral (select change_summary(null, u.summary::jsonb)) x(summary)
                join item s on s.id = u.source and s.project_id = ?
                where s.item_type in ('GOAL','BIZ_REQ','BA_REQ','IT_REQ') or s.origin = 'NEW'
                   or exists (select 1 from link l join item b on b.id = l.from_id
                              where l.link_type = 'REQ_ITEM' and l.to_id = s.id and b.deleted_at is null)),
            reach(source, id, flagged, depth) as (
                select source, source, false, 0 from src
              union
                select r.source, n.id, n.flagged, r.depth + 1 from reach r
                cross join lateral (
                    select l.to_id as next from link l where l.from_id = r.id and l.link_type = any(?::text[])
                    union all
                    select l.from_id from link l where l.to_id = r.id and l.link_type = any(?::text[])) x
                join item i on i.id = x.next and i.deleted_at is null
                left join item ip on ip.id = i.parent_id
                cross join lateral (values (i.id, true), (i.parent_id, false)) n(id, flagged)
                where r.depth < ? and n.id is not null and (ip.id is null or ip.deleted_at is null)),
            flagged as (
                select distinct r.id, r.source from reach r join item i on i.id = r.id
                where r.flagged and r.id <> r.source and i.parent_id is distinct from r.source),
            folded(source, kept, summary, rev) as materialized (
                select k.source, k.kept, y.summary, hashtextextended(y.summary::text, 0)
                from (select distinct x.source_id, x.summary_rev from flagged f join impact_flag x on x.item_id = f.id and x.source_id = f.source) k(source, kept)
                join src s on s.source = k.source
                left join impact_summary o on o.rev = k.kept
                cross join lateral (select change_summary(o.summary, s.summary)) y(summary)),
            stored as (
                insert into impact_summary (rev, source_id, summary, said, kind)
                select distinct on (a.rev) a.rev, a.source, a.summary,
                  coalesce(jsonb_array_length(a.summary->'lines'), 0) + coalesce((a.summary->>'more')::int, 0),
                  impact_kind(t.item_type, a.summary)
                from (select s.source, s.rev, s.summary from src s where exists (select 1 from flagged f where f.source = s.source)
                      union all select source, rev, summary from folded) a
                join item t on t.id = a.source
                where a.summary is not null
                order by a.rev
                on conflict (rev) do update set source_id = impact_summary.source_id),
            raised as (
                insert into impact_raise (project_id, item_id, source_id, actor_id, at)
                select i.project_id, f.id, f.source, s.actor, s.at
                from flagged f join item i on i.id = f.id join src s on s.source = f.source
                where not exists (select 1 from impact_flag x where x.item_id = f.id and x.source_id = f.source)),
            ins as (
                insert into impact_flag (item_id, source_id, project_id, item_type, actor_id, at, summary_rev)
                select f.id, f.source, ?, i.item_type, s.actor, s.at, s.rev
                from flagged f join item i on i.id = f.id join src s on s.source = f.source
                order by f.id, f.source
                on conflict (item_id, source_id) do update set
                  actor_id = case when excluded.at >= impact_flag.at then excluded.actor_id else impact_flag.actor_id end,
                  at = greatest(excluded.at, impact_flag.at),
                  summary_rev = coalesce((select d.rev from folded d where d.source = excluded.source_id and d.kept is not distinct from impact_flag.summary_rev),
                    excluded.summary_rev)
                returning item_id, source_id, actor_id, at)
            select ins.item_id, ins.source_id, ins.actor_id, ins.at, i.item_type, i.parent_id, i.owner_ids
            from ins join item i on i.id = ins.item_id
            order by ins.item_id, ins.source_id""";

    private final JdbcClient jdbc;

    ImpactRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    private static String[] linkTypes(LinkType.Impact direction) {
        return Arrays.stream(LinkType.values()).filter(t -> t.impact() == direction).map(Enum::name).toArray(String[]::new);
    }

    /** Flags what the sources reach within {@code hops}; the rows written or refreshed. */
    List<Flagged> propagate(long projectId, List<Source> sources, int hops) {
        if (sources.isEmpty()) return List.of();
        Long[] ids = sources.stream().map(Source::sourceId).toArray(Long[]::new);
        Long[] actors = sources.stream().map(Source::actorId).toArray(Long[]::new);
        String[] ats = sources.stream().map(s -> s.at().toString()).toArray(String[]::new);
        String[] said = sources.stream().map(s -> Summary.json(s.summary())).toArray(String[]::new);
        return jdbc.sql(PROPAGATE).param(ids).param(actors).param(ats).param(said).param(projectId).param(DOWNSTREAM).param(UPSTREAM).param(hops)
                .param(projectId)
                .query((rs, n) -> new Flagged(rs.getLong("item_id"), ItemType.valueOf(rs.getString("item_type")),
                        rs.getObject("parent_id", Long.class), ItemRepository.longs(rs, "owner_ids"), rs.getLong("source_id"),
                        rs.getLong("actor_id"), instant(rs, "at")))
                .list();
    }

    /** The open flags of each item now (0 for none), with what its lists are keyed by. */
    List<ItemCount> counts(Collection<Long> itemIds) {
        return jdbc.sql("""
                select i.id, i.item_type, i.parent_id, (select count(*) from impact_flag f where f.item_id = i.id) as n
                from item i where i.id = any(?) order by i.id""")
                .param(itemIds.toArray(Long[]::new))
                .query((rs, n) -> new ItemCount(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")),
                        rs.getObject("parent_id", Long.class), rs.getInt("n")))
                .list();
    }

    /** The live items of one list with open flags, and how many each has. One grouped query. */
    Map<Long, Integer> counts(long projectId, ItemType type, Long parentId) {
        Map<Long, Integer> out = new HashMap<>();
        var q = jdbc.sql("""
                select f.item_id, count(*) as n
                from impact_flag f
                join item i on i.id = f.item_id
                left join item p on p.id = i.parent_id
                where f.project_id = ? and f.item_type = ? and i.deleted_at is null and (p.id is null or p.deleted_at is null)"""
                + (parentId == null ? "" : " and i.parent_id = ?") + """

                group by f.item_id""").param(projectId).param(type.name());
        if (parentId != null) q = q.param(parentId);
        q.query(rs -> {
            out.put(rs.getLong("item_id"), rs.getInt("n"));
        });
        return out;
    }

    int count(long itemId) {
        return jdbc.sql("select count(*) from impact_flag where item_id = ?").param(itemId).query(Integer.class).single();
    }

    Optional<Target> target(long itemId) {
        return jdbc.sql("select project_id, item_type, parent_id, biz_id, created_by, owner_ids from item where id = ?").param(itemId)
                .query((rs, n) -> new Target(rs.getLong("project_id"), ItemType.valueOf(rs.getString("item_type")),
                        rs.getObject("parent_id", Long.class), rs.getObject("biz_id", Long.class), rs.getLong("created_by"),
                        ItemRepository.longs(rs, "owner_ids")))
                .optional();
    }

    /** The item's open flags, the newest first. */
    List<ImpactView.Reason> reasons(long itemId) {
        return reasons(List.of(itemId)).getOrDefault(itemId, List.of());
    }

    /** The open flags of each of the items, the newest first, by item; an item without any is left out. */
    Map<Long, List<ImpactView.Reason>> reasons(Collection<Long> itemIds) {
        Map<Long, List<ImpactView.Reason>> out = new LinkedHashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("""
                select f.item_id, s.id, s.item_type, s.code, s.name, s.origin, s.status, s.biz_id, f.actor_id, u.display_name, f.at,
                       m.summary::text as summary, m.kind
                from impact_flag f join item s on s.id = f.source_id join app_user u on u.id = f.actor_id
                  left join impact_summary m on m.rev = f.summary_rev
                where f.item_id = any(?) order by f.item_id, f.at desc, f.source_id""")
                .param(itemIds.toArray(Long[]::new))
                .query(rs -> {
                    out.computeIfAbsent(rs.getLong("item_id"), k -> new ArrayList<>()).add(new ImpactView.Reason(
                            new ItemRef(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"),
                                    rs.getString("origin"), rs.getString("status"), rs.getObject("biz_id", Long.class)),
                            new ImpactView.Person(rs.getLong("actor_id"), rs.getString("display_name")), instant(rs, "at"),
                            text(rs.getString("summary")), rs.getString("kind"), null));
                });
        return out;
    }

    /** A kept summary's sentence; null for none. */
    static String text(String summaryJson) {
        Summary s = Summary.parse(summaryJson);
        return s == null || s.none() ? null : s.text();
    }


    /** The owner's open rows of each kind: the sources, and the owner's live items they flagged. */
    Map<String, ImpactView.Same> same(long ownerId, long projectId, Collection<String> kinds) {
        Map<String, ImpactView.Same> out = new HashMap<>();
        if (kinds.isEmpty()) return out;
        jdbc.sql("""
                select m.kind, count(distinct f.source_id)::int, count(distinct f.item_id)::int
                from impact_flag f join impact_summary m on m.rev = f.summary_rev
                  join item i on i.id = f.item_id
                  left join item p on p.id = i.parent_id
                where ? = any(i.owner_ids) and i.project_id = ? and m.kind = any(?) and i.deleted_at is null and (p.id is null or p.deleted_at is null)
                group by m.kind""")
                .param(ownerId).param(projectId).param(kinds.toArray(String[]::new))
                .query(rs -> {
                    out.put(rs.getString(1), new ImpactView.Same(rs.getInt(2), rs.getInt(3)));
                });
        return out;
    }

    /** One open row of a kind of change: its source, and the owner's item it flagged with the item's code (PARENT › CODE). */
    record OfKind(long sourceId, String code, Owned owned) {}

    /** The owner's open rows of the kind in the project, by the item's code. */
    List<OfKind> ofKind(long ownerId, long projectId, String kind) {
        return jdbc.sql("""
                select f.source_id, coalesce(p.code || ' › ', '') || i.code as code,
                       i.id, i.project_id, i.item_type, i.parent_id, i.biz_id, i.created_by, i.owner_ids
                from impact_flag f join impact_summary m on m.rev = f.summary_rev
                  join item i on i.id = f.item_id
                  left join item p on p.id = i.parent_id
                where ? = any(i.owner_ids) and i.project_id = ? and m.kind = ? and i.deleted_at is null and (p.id is null or p.deleted_at is null)
                order by 2, i.id, f.source_id""")
                .param(ownerId).param(projectId).param(kind)
                .query((rs, n) -> new OfKind(rs.getLong("source_id"), rs.getString("code"), new Owned(rs.getLong("id"),
                        new Target(rs.getLong("project_id"), ItemType.valueOf(rs.getString("item_type")), rs.getObject("parent_id", Long.class),
                                rs.getObject("biz_id", Long.class), rs.getLong("created_by"), ItemRepository.longs(rs, "owner_ids")))))
                .list();
    }

    private static final String UNKEPT = "not exists (select 1 from impact_flag f where f.source_id = s.source_id and f.summary_rev = s.rev)";

    /**
     * Drops the sources' stored summaries no flag keeps any more: after a pass folded them into new ones, or a 확인
     * cleared their last flag. A row another transaction holds is left for the next drop: a pass locks each summary it
     * points flags at ({@link #PROPAGATE}). The rows locked here are looked at again in a new statement, which sees every
     * flag committed before the lock, and no flag can point at them until this transaction ends.
     */
    void dropUnkept(Collection<Long> sourceIds) {
        if (sourceIds.isEmpty()) return;
        Long[] unkept = jdbc.sql("select s.rev from impact_summary s where s.source_id = any(?) and " + UNKEPT + " order by s.rev for update skip locked")
                .param(sourceIds.toArray(Long[]::new)).query(Long.class).list().toArray(Long[]::new);
        if (unkept.length == 0) return;
        jdbc.sql("delete from impact_summary s where s.rev = any(?) and " + UNKEPT).param(unkept).update();
    }

    /** A source whose flag 확인 cleared. */
    record Cleared(long sourceId, String code) {}

    /** Deletes the item's flags, locked first in key order like {@link #propagate} writes them; their sources by code. */
    List<Cleared> clear(long itemId) {
        jdbc.sql("select 1 from impact_flag where item_id = ? order by source_id for update").param(itemId).query(Integer.class).list();
        return jdbc.sql("""
                with d as (delete from impact_flag where item_id = ? returning source_id)
                select s.id, s.code from d join item s on s.id = d.source_id order by s.code""")
                .param(itemId).query((rs, n) -> new Cleared(rs.getLong(1), rs.getString(2))).list();
    }

    /** One owner's open flags from one source. */
    record OwnerSource(long ownerId, long sourceId) {}

    /**
     * The open flags of each owner from each source, on live items whose parent (if any) is live, and the summary of the
     * one that tells the most (the flag open longest has gathered the most changes); pairs with none left out.
     */
    Map<OwnerSource, Open> openOwned(Collection<Long> sourceIds, Collection<Long> ownerIds) {
        Map<OwnerSource, Open> out = new HashMap<>();
        if (sourceIds.isEmpty() || ownerIds.isEmpty()) return out;
        jdbc.sql("""
                select g.owner_id, g.source_id, g.n, (select m.summary::text from impact_summary m where m.rev = g.rev)
                from (
                  select o.owner_id, f.source_id, count(*)::int as n, (array_agg(f.summary_rev order by m.said desc nulls last, f.item_id))[1] as rev
                  from impact_flag f
                    join item i on i.id = f.item_id
                    cross join unnest(i.owner_ids) o(owner_id)
                    left join item p on p.id = i.parent_id
                    left join impact_summary m on m.rev = f.summary_rev
                  where f.source_id = any(?) and o.owner_id = any(?) and i.deleted_at is null and (p.id is null or p.deleted_at is null)
                  group by o.owner_id, f.source_id) g""")
                .param(sourceIds.toArray(Long[]::new)).param(ownerIds.toArray(Long[]::new))
                .query(rs -> {
                    out.put(new OwnerSource(rs.getLong(1), rs.getLong(2)), new Open(rs.getInt(3), Summary.parse(rs.getString(4))));
                });
        return out;
    }

    /** A flagged item, and what deciding who may clear it needs. */
    record Owned(long itemId, Target target) {}

    /** The live items (whose parent, if any, is live) the user owns that the source flagged, by id. */
    List<Owned> flaggedOwned(long sourceId, long ownerId) {
        return jdbc.sql("""
                select i.id, i.project_id, i.item_type, i.parent_id, i.biz_id, i.created_by, i.owner_ids from impact_flag f
                  join item i on i.id = f.item_id
                  left join item p on p.id = i.parent_id
                where f.source_id = ? and ? = any(i.owner_ids) and i.deleted_at is null and (p.id is null or p.deleted_at is null)
                order by i.id""")
                .param(sourceId).param(ownerId)
                .query((rs, n) -> new Owned(rs.getLong("id"), new Target(rs.getLong("project_id"), ItemType.valueOf(rs.getString("item_type")),
                        rs.getObject("parent_id", Long.class), rs.getObject("biz_id", Long.class), rs.getLong("created_by"),
                        ItemRepository.longs(rs, "owner_ids"))))
                .list();
    }

    /** Deletes the source's flag on each item, locked first in (item, source) order like {@link #propagate}; the items cleared. */
    List<Long> clearSource(long sourceId, List<Long> itemIds) {
        if (itemIds.isEmpty()) return List.of();
        Long[] ids = itemIds.toArray(Long[]::new);
        jdbc.sql("select 1 from impact_flag where source_id = ? and item_id = any(?) order by item_id for update").param(sourceId).param(ids)
                .query(Integer.class).list();
        return jdbc.sql("delete from impact_flag where source_id = ? and item_id = any(?) returning item_id").param(sourceId).param(ids)
                .query(Long.class).list().stream().sorted().toList();
    }

    String code(long itemId) {
        return jdbc.sql("select code from item where id = ?").param(itemId).query(String.class).optional().orElse("");
    }

    private static Instant instant(ResultSet rs, String col) throws SQLException {
        OffsetDateTime t = rs.getObject(col, OffsetDateTime.class);
        return t == null ? null : t.toInstant();
    }
}
