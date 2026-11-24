package req.link;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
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
    record LinkRow(long id, long projectId, LinkType type, long fromId, long toId) {}

    /** One link met by the trace walk: {@code anchorId} is the end already in the walk, {@code other} the new one. */
    record TraceRow(long anchorId, long linkId, LinkType type, Map<String, Object> attrs, ItemRef other) {}

    private static final String LIVE_ENDS = " and f.deleted_at is null and t.deleted_at is null "
            + "and (f.parent_id is null or pf.deleted_at is null) and (t.parent_id is null or pt.deleted_at is null)";
    private static final String VIEW_FROM = """
            select l.id, l.project_id, l.link_type, l.attrs::text as attrs,
              f.id as f_id, f.item_type as f_type, f.code as f_code, f.name as f_name, f.origin as f_origin, f.status as f_status, f.biz_id as f_biz,
              t.id as t_id, t.item_type as t_type, t.code as t_code, t.name as t_name, t.origin as t_origin, t.status as t_status, t.biz_id as t_biz
            from link l join item f on f.id = l.from_id join item t on t.id = l.to_id
              left join item pf on pf.id = f.parent_id left join item pt on pt.id = t.parent_id
            """;

    private static final String FOR_LIST = VIEW_FROM + """
            join (select l2.id from item i join link l2 on l2.from_id = i.id
                    where i.project_id = ? and i.item_type = ? and i.deleted_at is null
                  union
                  select l3.id from item i join link l3 on l3.to_id = i.id
                    where i.project_id = ? and i.item_type = ? and i.deleted_at is null) ids on ids.id = l.id
            where true""" + LIVE_ENDS + " order by l.id";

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
        return json == null ? Map.of() : mapReader.readValue(json);
    }

    private static ItemRef ref(ResultSet rs, String p) throws SQLException {
        return new ItemRef(rs.getLong(p + "id"), ItemType.valueOf(rs.getString(p + "type")), rs.getString(p + "code"), rs.getString(p + "name"),
                rs.getString(p + "origin"), rs.getString(p + "status"), rs.getObject(p + "biz", Long.class));
    }

    private LinkView linkView(ResultSet rs, int n) throws SQLException {
        return new LinkView(rs.getLong("id"), LinkType.valueOf(rs.getString("link_type")), ref(rs, "f_"), ref(rs, "t_"),
                attrs(rs.getString("attrs")));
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

    // ---- reads

    Optional<LinkRow> find(long id) {
        return jdbc.sql("select id, project_id, link_type, from_id, to_id from link where id = ?").param(id)
                .query((rs, n) -> new LinkRow(rs.getLong("id"), rs.getLong("project_id"), LinkType.valueOf(rs.getString("link_type")),
                        rs.getLong("from_id"), rs.getLong("to_id")))
                .optional();
    }

    /** With its ends as they are now, deleted or not. */
    Optional<LinkView> view(long id) {
        return jdbc.sql(VIEW_FROM + "where l.id = ?").param(id).query(this::linkView).optional();
    }

    /** Links touching the item whose other end is live; the item itself must be live. */
    List<LinkView> forItem(long itemId) {
        return jdbc.sql(VIEW_FROM + "where (l.from_id = ? or l.to_id = ?)" + LIVE_ENDS + " order by l.id").param(itemId).param(itemId)
                .query(this::linkView).list();
    }

    /**
     * Links where either end is a live item of the type and both ends are live. Two index-driven branches (live items of
     * the type via item_list, then link_from or link_to) joined as a union, so a link with both ends of the type appears once.
     */
    List<LinkView> forList(long projectId, ItemType type) {
        return jdbc.sql(FOR_LIST).param(projectId).param(type.name()).param(projectId).param(type.name()).query(this::linkView).list();
    }

    /** The plan of {@link #forList}, for tests. */
    List<String> explainForList(long projectId, ItemType type) {
        return jdbc.sql("explain " + FOR_LIST).param(projectId).param(type.name()).param(projectId).param(type.name())
                .query(String.class).list();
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

    private static String traceCols(String a) {
        return a + ".id as o_id, " + a + ".item_type as o_type, " + a + ".code as o_code, " + a + ".name as o_name, " + a + ".origin as o_origin, "
                + a + ".status as o_status, " + a + ".biz_id as o_biz";
    }

    private TraceRow traceRow(ResultSet rs, int n) throws SQLException {
        return new TraceRow(rs.getLong("anchor_id"), rs.getLong("link_id"), LinkType.valueOf(rs.getString("link_type")),
                attrs(rs.getString("attrs")), ref(rs, "o_"));
    }

    /** Those of {@code ids} that a live BA 요구사항 links to (REQ_ITEM): a 현행 one shows 변경. */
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
