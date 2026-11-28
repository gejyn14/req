package req.link;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.item.ItemLabel;
import req.meta.ItemType;
import req.meta.LinkType;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.ObjectReader;
import tools.jackson.databind.ObjectWriter;
import tools.jackson.databind.json.JsonMapper;

/** SQL for link, plus the history rows a link change writes on its endpoints. */
@Repository
class LinkRepository {

    /** A locked endpoint item; {@code bizId} falls back to the parent's for a child item. */
    record Endpoint(long id, ItemType type, String code, long projectId, Long bizId, long createdBy, boolean deleted) {}

    /** One stored link without its ends' details. */
    record LinkRow(long id, long projectId, LinkType type, long fromId, long toId, long createdBy) {}

    /** One link met by the trace walk: {@code anchorId} is the end already in the walk, {@code other} the new one. */
    record TraceRow(long anchorId, long linkId, LinkType type, Map<String, Object> attrs, ItemRef other) {}

    private static final String VIEW_COLS = "l.id, l.link_type, l.from_id, l.to_id, l.attrs::text as attrs";
    /** Live: not deleted, and a child's parent not deleted either. */
    private static final String LIVE = " %1$s.deleted_at is null and (%1$s.parent_id is null or exists "
            + "(select 1 from item p where p.id = %1$s.parent_id and p.deleted_at is null))";

    /**
     * Links with an end among the type's items that are not deleted, each once: from them (link_from), then to them
     * (link_to) from an item of another type. Whether both ends are live is left to the ends' labels. Unordered: the
     * list's store orders links by id.
     */
    private static final String FOR_LIST = """
            select %1$s from item i join link l on l.from_id = i.id
            where i.project_id = ? and i.item_type = ? and i.deleted_at is null
            union all
            select %1$s from item i join link l on l.to_id = i.id join item f on f.id = l.from_id
            where i.project_id = ? and i.item_type = ? and i.deleted_at is null and f.item_type <> i.item_type""".formatted(VIEW_COLS);

    private final JdbcClient jdbc;
    private final ObjectReader mapReader;
    private final ObjectWriter writer;

    LinkRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.mapReader = json.readerFor(Map.class).with(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS);
        this.writer = json.writer();
    }

    private static OffsetDateTime utc(Instant t) {
        return t.atOffset(ZoneOffset.UTC);
    }

    private static Long[] longs(Collection<Long> c) {
        return c.toArray(Long[]::new);
    }

    private Map<String, Object> attrs(String json) {
        return json == null || json.equals("{}") ? Map.of() : mapReader.readValue(json);
    }

    private static ItemRef ref(ResultSet rs, String p) throws SQLException {
        return new ItemRef(rs.getLong(p + "id"), ItemType.valueOf(rs.getString(p + "type")), rs.getString(p + "code"), rs.getString(p + "name"),
                rs.getString(p + "origin"), rs.getString(p + "status"), rs.getObject(p + "biz", Long.class));
    }

    private LinkView linkView(ResultSet rs, int n) throws SQLException {
        return new LinkView(rs.getLong("id"), LinkType.valueOf(rs.getString("link_type")), rs.getLong("from_id"), rs.getLong("to_id"),
                attrs(rs.getString("attrs")));
    }

    private static ItemLabel label(ResultSet rs, int n) throws SQLException {
        return new ItemLabel(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"));
    }

    // ---- locks and checks

    /** Locks the items (live or deleted) in ascending id order; missing ids are simply absent from the result. */
    List<Endpoint> lockItems(Collection<Long> ids) {
        return jdbc.sql("""
                select i.id, i.item_type, i.code, i.project_id, coalesce(i.biz_id, p.biz_id) as biz_id, i.created_by, i.deleted_at is not null as deleted
                from item i left join item p on p.id = i.parent_id where i.id = any(?) order by i.id for update of i""")
                .param(longs(ids)).query((rs, n) -> new Endpoint(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"),
                        rs.getLong("project_id"), rs.getObject("biz_id", Long.class), rs.getLong("created_by"), rs.getBoolean("deleted")))
                .list();
    }

    /** An item as a link's change names it: a child row with its parent, the item a change of the row is a change of. */
    record Placed(long id, ItemType type, Long parentId, String code) {
        long root() {
            return parentId == null ? id : parentId;
        }
    }

    /** The items by id, those that exist. */
    Map<Long, Placed> placed(Collection<Long> ids) {
        Map<Long, Placed> out = new HashMap<>();
        if (ids.isEmpty()) return out;
        jdbc.sql("select id, item_type, parent_id, code from item where id = any(?)").param(longs(ids))
                .query(rs -> {
                    out.put(rs.getLong(1), new Placed(rs.getLong(1), ItemType.valueOf(rs.getString(2)), rs.getObject(3, Long.class), rs.getString(4)));
                });
        return out;
    }

    long countIncoming(LinkType type, long toId) {
        return jdbc.sql("select count(*) from link where link_type = ? and to_id = ?").param(type.name()).param(toId).query(Long.class).single();
    }

    boolean exists(LinkType type, long fromId, long toId) {
        return jdbc.sql("select exists (select 1 from link where link_type = ? and from_id = ? and to_id = ?)")
                .param(type.name()).param(fromId).param(toId).query(Boolean.class).single();
    }

    // ---- writes

    /** The new id, or empty when the link already exists. */
    Optional<Long> insert(long projectId, LinkType type, long fromId, long toId, Map<String, Object> attrs, long userId, Instant now) {
        return jdbc.sql("""
                insert into link (project_id, link_type, from_id, to_id, attrs, created_by, created_at) values (?, ?, ?, ?, ?::jsonb, ?, ?)
                on conflict (link_type, from_id, to_id) do nothing returning id""")
                .param(projectId).param(type.name()).param(fromId).param(toId).param(writer.writeValueAsString(attrs)).param(userId)
                .param(utc(now)).query(Long.class).optional();
    }

    /** One link from {@code fromId} to each target in one statement; the new links' ids by target, none for a link that exists. */
    Map<Long, Long> insertTargets(long projectId, LinkType type, long fromId, Collection<Long> toIds, long userId, Instant now) {
        Map<Long, Long> out = new HashMap<>();
        jdbc.sql("""
                insert into link (project_id, link_type, from_id, to_id, attrs, created_by, created_at)
                select ?, ?, ?, t.to_id, '{}'::jsonb, ?, ? from unnest(?::bigint[]) t(to_id)
                on conflict (link_type, from_id, to_id) do nothing returning id, to_id""")
                .param(projectId).param(type.name()).param(fromId).param(userId).param(utc(now)).param(longs(toIds))
                .query(rs -> {
                    out.put(rs.getLong(2), rs.getLong(1));
                });
        return out;
    }

    /** {@link #insertHistory} for a link from {@code from} to each of {@code tos}, in one statement. */
    void insertTargetsHistory(UUID batchId, long userId, Instant at, LinkType type, Endpoint from, List<Endpoint> tos) {
        int n = tos.size() * 2;
        Long[] items = new Long[n];
        String[] values = new String[n];
        String fromValue = writer.writeValueAsString(Map.of("id", from.id(), "code", from.code()));
        for (int i = 0; i < tos.size(); i++) {
            Endpoint to = tos.get(i);
            items[2 * i] = from.id();
            values[2 * i] = writer.writeValueAsString(Map.of("id", to.id(), "code", to.code()));
            items[2 * i + 1] = to.id();
            values[2 * i + 1] = fromValue;
        }
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value)
                select t.item_id, ?, ?, ?, 'UPDATE', ?, null, t.value::jsonb
                from unnest(?::bigint[], ?::text[]) with ordinality as t(item_id, value, ord) order by t.ord""")
                .param(batchId).param(userId).param(utc(at)).param("link." + type.name()).param(items).param(values).update();
    }

    List<LinkView> views(Collection<Long> ids) {
        return jdbc.sql("select " + VIEW_COLS + " from link l where l.id = any(?) order by l.id").param(longs(ids)).query(this::linkView).list();
    }

    boolean delete(long id) {
        return jdbc.sql("delete from link where id = ?").param(id).update() > 0;
    }

    void setAttrs(long id, Map<String, Object> attrs) {
        jdbc.sql("update link set attrs = ?::jsonb where id = ?").param(writer.writeValueAsString(attrs)).param(id).update();
    }

    /** One UPDATE history row per endpoint: field {@code link.<TYPE>}, the other end as value; {@code added} picks the column. */
    void insertHistory(UUID batchId, long userId, Instant at, LinkType type, Endpoint from, Endpoint to, boolean added) {
        history(batchId, userId, at, type, from.id(), to, added);
        history(batchId, userId, at, type, to.id(), from, added);
    }

    private void history(UUID batchId, long userId, Instant at, LinkType type, long itemId, Endpoint other, boolean added) {
        String value = writer.writeValueAsString(Map.of("id", other.id(), "code", other.code()));
        jdbc.sql("insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value) "
                + "values (?, ?, ?, ?, 'UPDATE', ?, ?::jsonb, ?::jsonb)")
                .param(itemId).param(batchId).param(userId).param(utc(at)).param("link." + type.name())
                .param(added ? null : value).param(added ? value : null).update();
    }

    /** One UPDATE history row per endpoint for an attribute change, carrying the old and new attrs. */
    void insertAttrsHistory(UUID batchId, long userId, Instant at, LinkType type, Endpoint from, Endpoint to, Map<String, Object> oldAttrs,
            Map<String, Object> newAttrs) {
        attrsHistory(batchId, userId, at, type, from.id(), to, oldAttrs, newAttrs);
        attrsHistory(batchId, userId, at, type, to.id(), from, oldAttrs, newAttrs);
    }

    private void attrsHistory(UUID batchId, long userId, Instant at, LinkType type, long itemId, Endpoint other, Map<String, Object> oldAttrs,
            Map<String, Object> newAttrs) {
        jdbc.sql("insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value) "
                + "values (?, ?, ?, ?, 'UPDATE', ?, ?::jsonb, ?::jsonb)")
                .param(itemId).param(batchId).param(userId).param(utc(at)).param("link." + type.name())
                .param(writer.writeValueAsString(Map.of("id", other.id(), "code", other.code(), "attrs", oldAttrs)))
                .param(writer.writeValueAsString(Map.of("id", other.id(), "code", other.code(), "attrs", newAttrs)))
                .update();
    }

    /** Links of many types and directions in one statement; one that exists already is left out of the answer. */
    List<LinkView> insertMany(long projectId, List<LinkType> types, List<Long> fromIds, List<Long> toIds, long userId, Instant now) {
        if (types.isEmpty()) return List.of();
        return jdbc.sql("""
                insert into link (project_id, link_type, from_id, to_id, attrs, created_by, created_at)
                select ?, t.link_type, t.from_id, t.to_id, '{}'::jsonb, ?, ? from unnest(?::text[], ?::bigint[], ?::bigint[]) as t(link_type, from_id, to_id)
                on conflict (link_type, from_id, to_id) do nothing returning id, link_type, from_id, to_id, attrs::text as attrs""")
                .param(projectId).param(userId).param(utc(now)).param(types.stream().map(Enum::name).toArray(String[]::new))
                .param(longs(fromIds)).param(longs(toIds)).query(this::linkView).list();
    }

    /** Deletes the links, and gives each as it was. */
    List<LinkView> deleteMany(Collection<Long> ids) {
        if (ids.isEmpty()) return List.of();
        return jdbc.sql("delete from link where id = any(?) returning id, link_type, from_id, to_id, attrs::text as attrs").param(longs(ids))
                .query(this::linkView).list();
    }

    /**
     * History rows in one statement, in order: on {@code items[i]}, field {@code fields[i]}, the other end's {id, code} as
     * {@code olds[i]} (a removal) or {@code news[i]} (an addition), the other null.
     */
    void insertHistoryRows(UUID batchId, long userId, Instant at, List<Long> items, List<String> fields, List<String> olds, List<String> news,
            String cause) {
        if (items.isEmpty()) return;
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value, cause)
                select t.item_id, ?, ?, ?, 'UPDATE', t.field, t.old_value::jsonb, t.new_value::jsonb, ?
                from unnest(?::bigint[], ?::text[], ?::text[], ?::text[]) with ordinality as t(item_id, field, old_value, new_value, ord)
                order by t.ord""")
                .param(batchId).param(userId).param(utc(at)).param(new org.springframework.jdbc.core.SqlParameterValue(java.sql.Types.VARCHAR, cause))
                .param(longs(items)).param(fields.toArray(String[]::new))
                .param(olds.toArray(String[]::new)).param(news.toArray(String[]::new)).update();
    }

    /** A history value naming the other end of a link. */
    String endValue(long id, String code) {
        return writer.writeValueAsString(Map.of("id", id, "code", code));
    }

    // ---- reads for link cells (LinkCells)

    /** A live item a code or an id names. */
    record Named(long id, ItemType type, String code, String name) {
        ItemLabel label() {
            return new ItemLabel(id, type, code, name);
        }
    }

    /** One link as a cell sees it: the link, who made it, and both ends with whether each is live. */
    record Held(long id, LinkType type, long fromId, long toId, long createdBy, Named from, boolean fromLive, Named to, boolean toLive) {}

    /** The live items of the project with any of the codes (a child only while its parent is live too). */
    List<Named> liveByCode(long projectId, Collection<String> codes) {
        if (codes.isEmpty()) return List.of();
        return jdbc.sql("select i.id, i.item_type, i.code, i.name from item i left join item p on p.id = i.parent_id where i.project_id = ? "
                + "and i.code = any(?) and i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)")
                .param(projectId).param(codes.toArray(String[]::new)).query(LinkRepository::named).list();
    }

    /** Those of the codes that only a deleted item of the project (or a child of a deleted one) has. */
    List<String> deletedCodes(long projectId, Collection<String> codes) {
        if (codes.isEmpty()) return List.of();
        return jdbc.sql("select distinct i.code from item i left join item p on p.id = i.parent_id where i.project_id = ? "
                + "and lower(i.code) = any(?) and i.code = any(?) and (i.deleted_at is not null or p.deleted_at is not null)")
                .param(projectId).param(codes.stream().map(c -> c.toLowerCase(java.util.Locale.ROOT)).toArray(String[]::new))
                .param(codes.toArray(String[]::new)).query(String.class).list();
    }

    /** The live items of the project among the ids. */
    List<Named> liveByIds(long projectId, Collection<Long> ids) {
        if (ids.isEmpty()) return List.of();
        return jdbc.sql("select i.id, i.item_type, i.code, i.name from item i left join item p on p.id = i.parent_id where i.project_id = ? "
                + "and i.id = any(?) and i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)")
                .param(projectId).param(longs(ids)).query(LinkRepository::named).list();
    }

    /** The links of the types with an end among {@code ids}, with both ends. */
    List<Held> held(Collection<Long> ids, Collection<LinkType> types) {
        if (ids.isEmpty() || types.isEmpty()) return List.of();
        Long[] in = longs(ids);
        return jdbc.sql("""
                select l.id, l.link_type, l.from_id, l.to_id, l.created_by,
                  f.item_type as f_type, f.code as f_code, f.name as f_name,
                  f.deleted_at is null and (f.parent_id is null or pf.deleted_at is null) as f_live,
                  t.item_type as t_type, t.code as t_code, t.name as t_name,
                  t.deleted_at is null and (t.parent_id is null or pt.deleted_at is null) as t_live
                from link l join item f on f.id = l.from_id left join item pf on pf.id = f.parent_id
                join item t on t.id = l.to_id left join item pt on pt.id = t.parent_id
                where l.link_type = any(?) and (l.from_id = any(?) or l.to_id = any(?)) order by l.id""")
                .param(types.stream().map(Enum::name).toArray(String[]::new)).param(in).param(in)
                .query((rs, n) -> new Held(rs.getLong("id"), LinkType.valueOf(rs.getString("link_type")), rs.getLong("from_id"), rs.getLong("to_id"),
                        rs.getLong("created_by"),
                        new Named(rs.getLong("from_id"), ItemType.valueOf(rs.getString("f_type")), rs.getString("f_code"), rs.getString("f_name")),
                        rs.getBoolean("f_live"),
                        new Named(rs.getLong("to_id"), ItemType.valueOf(rs.getString("t_type")), rs.getString("t_code"), rs.getString("t_name")),
                        rs.getBoolean("t_live")))
                .list();
    }

    /** The items (live or deleted) as endpoints, without locking them. */
    List<Endpoint> endpoints(Collection<Long> ids) {
        if (ids.isEmpty()) return List.of();
        return jdbc.sql("""
                select i.id, i.item_type, i.code, i.project_id, coalesce(i.biz_id, p.biz_id) as biz_id, i.created_by,
                  i.deleted_at is not null or coalesce(p.deleted_at is not null, false) as deleted
                from item i left join item p on p.id = i.parent_id where i.id = any(?)""")
                .param(longs(ids)).query((rs, n) -> new Endpoint(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"),
                        rs.getLong("project_id"), rs.getObject("biz_id", Long.class), rs.getLong("created_by"), rs.getBoolean("deleted")))
                .list();
    }

    private static Named named(ResultSet rs, int n) throws SQLException {
        return new Named(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"));
    }

    // ---- reads

    Optional<LinkRow> find(long id) {
        return jdbc.sql("select id, project_id, link_type, from_id, to_id, created_by from link where id = ?").param(id)
                .query((rs, n) -> new LinkRow(rs.getLong("id"), rs.getLong("project_id"), LinkType.valueOf(rs.getString("link_type")),
                        rs.getLong("from_id"), rs.getLong("to_id"), rs.getLong("created_by")))
                .optional();
    }

    Optional<LinkView> view(long id) {
        return jdbc.sql("select " + VIEW_COLS + " from link l where l.id = ?").param(id).query(this::linkView).optional();
    }

    /** The ids of the links touching the item that the user made. */
    List<Long> madeBy(long itemId, long userId) {
        return jdbc.sql("select l.id from link l where (l.from_id = ? or l.to_id = ?) and l.created_by = ? order by l.id")
                .param(itemId).param(itemId).param(userId).query(Long.class).list();
    }

    /** Links touching the item whose other end is live; the item itself must be live. */
    LinkSet forItem(long itemId) {
        return liveOnly(jdbc.sql("select " + VIEW_COLS + " from link l where l.from_id = ? or l.to_id = ? order by l.id").param(itemId).param(itemId)
                .query(this::linkView).list());
    }

    /** Links where either end is a live item of the type and both ends are live. */
    LinkSet forList(long projectId, ItemType type) {
        return liveOnly(jdbc.sql(FOR_LIST).param(projectId).param(type.name()).param(projectId).param(type.name()).query(this::linkView).list());
    }

    /** Links of the types with an end among {@code ids} and both ends live. */
    LinkSet touching(Collection<Long> ids, Collection<LinkType> types) {
        if (ids.isEmpty()) return new LinkSet(List.of(), List.of());
        Long[] in = longs(ids);
        return liveOnly(jdbc.sql("select " + VIEW_COLS + " from link l where (l.from_id = any(?) or l.to_id = any(?)) and l.link_type = any(?) order by l.id")
                .param(in).param(in).param(types.stream().map(Enum::name).toArray(String[]::new)).query(this::linkView).list());
    }

    /** The plan of {@link #forList}'s links, for tests. */
    List<String> explainForList(long projectId, ItemType type) {
        return jdbc.sql("explain " + FOR_LIST).param(projectId).param(type.name()).param(projectId).param(type.name())
                .query(String.class).list();
    }

    /** The links whose ends are both live, with those ends' labels. */
    private LinkSet liveOnly(List<LinkView> links) {
        if (links.isEmpty()) return new LinkSet(List.of(), List.of());
        Map<Long, ItemLabel> live = new HashMap<>();
        for (ItemLabel l : jdbc.sql("select i.id, i.item_type, i.code, i.name from item i where i.id = any(?) and" + LIVE.formatted("i"))
                .param(longs(LinkView.ends(links))).query(LinkRepository::label).list()) {
            live.put(l.id(), l);
        }
        List<LinkView> kept = links.stream().filter(l -> live.containsKey(l.fromId()) && live.containsKey(l.toId())).toList();
        return new LinkSet(kept, LinkView.ends(kept).stream().map(live::get).toList());
    }

    /** The labels of the items, live or deleted. */
    List<ItemLabel> labels(Collection<Long> ids) {
        return jdbc.sql("select i.id, i.item_type, i.code, i.name from item i where i.id = any(?)").param(longs(ids)).query(LinkRepository::label).list();
    }

    /** The live items reached in one step from {@code ids} along links of {@code types}, one query for the whole level. */
    List<TraceRow> level(Collection<Long> ids, Collection<LinkType> types, boolean downstream) {
        String anchor = downstream ? "l.from_id" : "l.to_id";
        String other = downstream ? "t" : "f";
        String otherParent = downstream ? "pt" : "pf";
        String[] names = types.stream().map(Enum::name).toArray(String[]::new);
        return jdbc.sql("select l.id as link_id, l.link_type, l.attrs::text as attrs, " + anchor + " as anchor_id, " + traceCols(other)
                + " from link l join item f on f.id = l.from_id join item t on t.id = l.to_id left join item " + otherParent + " on "
                + otherParent + ".id = " + other + ".parent_id where " + anchor + " = any(?) and l.link_type = any(?) and " + other
                + ".deleted_at is null and (" + other + ".parent_id is null or " + otherParent + ".deleted_at is null)")
                .param(longs(ids)).param(names).query(this::traceRow).list();
    }

    /** The lateral links of one item in both directions. */
    List<TraceRow> lateral(long itemId, Collection<LinkType> types) {
        String[] names = types.stream().map(Enum::name).toArray(String[]::new);
        return jdbc.sql("select l.id as link_id, l.link_type, l.attrs::text as attrs, ? as anchor_id, " + traceCols("o")
                + " from link l join item o on o.id = case when l.from_id = ? then l.to_id else l.from_id end "
                + "left join item po on po.id = o.parent_id where (l.from_id = ? or l.to_id = ?) and l.link_type = any(?) "
                + "and o.deleted_at is null and (o.parent_id is null or po.deleted_at is null)")
                .param(itemId).param(itemId).param(itemId).param(itemId).param(names).query(this::traceRow).list();
    }

    /** One of {@link #usedByTargets}: what a 산출물 of the requirement uses, and that 산출물's code (the least, if several lead there). */
    public record UsedBy(ItemRef item, String via) {}

    /**
     * What the requirement's 산출물 use, two steps of USES deep (a 화면's 프로그램 and what those use): live, and not its
     * 산출물 already. A change to the requirement does not reach them (USES is followed upstream), so a BA links them too.
     */
    List<UsedBy> usedByTargets(long reqId, int limit) {
        return jdbc.sql("""
                with recursive reach(id, via, depth) as (
                  select l.to_id, l.to_id, 0 from link l where l.link_type = 'REQ_ITEM' and l.from_id = ?
                  union all
                  select u.to_id, r.via, r.depth + 1 from reach r join link u on u.from_id = r.id and u.link_type = 'USES' where r.depth < 2
                )
                select %s, min(v.code) as via
                from reach r join item o on o.id = r.id join item v on v.id = r.via
                where r.depth > 0 and %s and %s
                  and not exists (select 1 from link x where x.link_type = 'REQ_ITEM' and x.from_id = ? and x.to_id = o.id)
                group by o.id
                order by o.item_type, o.code
                limit ?""".formatted(traceCols("o"), LIVE.formatted("o"), LIVE.formatted("v")))
                .param(reqId).param(reqId).param(limit).query((rs, n) -> new UsedBy(ref(rs, "o_"), rs.getString("via"))).list();
    }

    private static String traceCols(String a) {
        return a + ".id as o_id, " + a + ".item_type as o_type, " + a + ".code as o_code, " + a + ".name as o_name, " + a + ".origin as o_origin, "
                + a + ".status as o_status, " + a + ".biz_id as o_biz";
    }

    private TraceRow traceRow(ResultSet rs, int n) throws SQLException {
        return new TraceRow(rs.getLong("anchor_id"), rs.getLong("link_id"), LinkType.valueOf(rs.getString("link_type")),
                attrs(rs.getString("attrs")), ref(rs, "o_"));
    }

    /** Those of {@code ids} that a live BA 요구사항 or IT 요건 links to (REQ_ITEM): a 현행 one shows 변경. */
    Set<Long> reqItemTargets(Collection<Long> ids) {
        if (ids.isEmpty()) return Set.of();
        return Set.copyOf(jdbc.sql("select distinct l.to_id from link l join item f on f.id = l.from_id "
                + "where l.link_type = 'REQ_ITEM' and l.to_id = any(?) and f.deleted_at is null").param(longs(ids)).query(Long.class).list());
    }

    /** The live item as a reference; empty when missing or deleted. */
    Optional<ItemRef> liveRef(long itemId) {
        return jdbc.sql("select " + traceCols("i") + " from item i left join item p on p.id = i.parent_id where i.id = ? and i.deleted_at is null "
                + "and (i.parent_id is null or p.deleted_at is null)").param(itemId).query((rs, n) -> ref(rs, "o_")).optional();
    }
}
