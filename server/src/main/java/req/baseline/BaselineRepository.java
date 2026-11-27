package req.baseline;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.link.LinkView;
import req.matrix.LiveItems;
import req.meta.ItemType;
import req.meta.LinkType;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.ObjectReader;
import tools.jackson.databind.json.JsonMapper;

/** SQL for baseline, baseline_item and baseline_link, and the live reads a copy and a comparison take. */
@Repository
class BaselineRepository {

    /** A USER field of a template: its values are user ids the copy names. */
    record UserField(ItemType type, String key) {}

    private static final String VIEW_COLS = "b.id, b.name, b.stage_id, s.name as stage_name, b.created_by, u.display_name, b.created_at, b.item_count, "
            + "b.link_count, b.document_count";
    private static final String VIEW_FROM = " from baseline b join app_user u on u.id = b.created_by join baseline_stage s on s.id = b.stage_id ";
    private static final String COPY_COLS = "item_type, code, name, biz_id, system_id, origin, owner_id, status, parent_id, sort_key, fields, version, "
            + "created_by, updated_by, updated_at";
    private static final String COPY_FROM_ITEM = "i.item_type, i.code, i.name, i.biz_id, i.system_id, i.origin, i.owner_id, i.status, i.parent_id, "
            + "i.sort_key, i.fields, i.version, i.created_by, i.updated_by, i.updated_at";
    private static final String DTO_COLS = "i.item_id as id, i.item_type, i.code, i.name, i.biz_id, i.system_id, i.origin, i.owner_id, i.status, "
            + "i.parent_id, i.sort_key, i.fields::text as fields, i.version, i.created_by, i.updated_by, i.updated_at";

    private final JdbcClient jdbc;
    private final JsonMapper json;
    private final ObjectReader mapReader;

    BaselineRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.json = json;
        this.mapReader = json.readerFor(Map.class).with(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS);
    }

    private static Instant instant(ResultSet rs, String col) throws SQLException {
        OffsetDateTime t = rs.getObject(col, OffsetDateTime.class);
        return t == null ? null : t.toInstant();
    }

    private BaselineView view(ResultSet rs, int n) throws SQLException {
        return new BaselineView(rs.getLong("id"), rs.getString("name"), new BaselineView.Stage(rs.getLong("stage_id"), rs.getString("stage_name")),
                new BaselineView.UserRef(rs.getLong("created_by"), rs.getString("display_name")), instant(rs, "created_at"), rs.getInt("item_count"),
                rs.getInt("link_count"), rs.getInt("document_count"));
    }

    private ItemDto dto(ResultSet rs, int n) throws SQLException {
        return dto(rs, "");
    }

    /** The item in the columns named {@code prefix + DTO column}; null when its id is. */
    private ItemDto dto(ResultSet rs, String prefix) throws SQLException {
        if (rs.getObject(prefix + "id") == null) return null;
        Map<String, Object> fields = mapReader.readValue(rs.getString(prefix + "fields"));
        return new ItemDto(rs.getLong(prefix + "id"), ItemType.valueOf(rs.getString(prefix + "item_type")), rs.getString(prefix + "code"),
                rs.getString(prefix + "name"), rs.getObject(prefix + "biz_id", Long.class), rs.getObject(prefix + "system_id", Long.class),
                rs.getString(prefix + "origin"), rs.getObject(prefix + "owner_id", Long.class), rs.getString(prefix + "status"),
                rs.getObject(prefix + "parent_id", Long.class), rs.getString(prefix + "sort_key"), fields, rs.getLong(prefix + "version"),
                rs.getLong(prefix + "created_by"), rs.getLong(prefix + "updated_by"), instant(rs, prefix + "updated_at"));
    }

    // ---- taking one

    boolean projectExists(long projectId) {
        return jdbc.sql("select exists (select 1 from project where id = ?)").param(projectId).query(Boolean.class).single();
    }

    /** Throws DuplicateKeyException when the project has a baseline of that name. */
    long insert(long projectId, String name, long stageId, long userId, Instant at) {
        return jdbc.sql("insert into baseline (project_id, name, stage_id, created_by, created_at, item_count, link_count, labels) "
                + "values (?, ?, ?, ?, ?, 0, 0, '{}') returning id")
                .param(projectId).param(name).param(stageId).param(userId).param(at.atOffset(ZoneOffset.UTC)).query(Long.class).single();
    }

    /** Copies the project's live items (a child's parent live too); how many. */
    int copyItems(long baselineId, long projectId) {
        return jdbc.sql("insert into baseline_item (baseline_id, item_id, " + COPY_COLS + ") select ?, i.id, " + COPY_FROM_ITEM
                + " from " + LiveItems.FROM + " where " + LiveItems.WHERE)
                .param(baselineId).param(projectId).update();
    }

    /**
     * Lets the planner count a copy's rows (ANALYZE samples this transaction's own). Until autovacuum gets there, a new
     * baseline_id reads as one row, and a join over both ends' copies (the link copy, the frozen reads) can plan a loop
     * over both: the second 기준선 of 50,050 items ran for minutes. The one column keeps it near 20 ms.
     */
    void analyze(String table) {
        jdbc.sql("analyze " + table + " (baseline_id)").update();
    }

    /** Copies the project's links whose two ends the copy holds; how many. */
    int copyLinks(long baselineId, long projectId) {
        return jdbc.sql("""
                insert into baseline_link (baseline_id, link_id, link_type, from_id, to_id, attrs)
                select ?, l.id, l.link_type, l.from_id, l.to_id, l.attrs from link l
                where l.project_id = ?
                  and exists (select 1 from baseline_item f where f.baseline_id = ? and f.item_id = l.from_id)
                  and exists (select 1 from baseline_item t where t.baseline_id = ? and t.item_id = l.to_id)""")
                .param(baselineId).param(projectId).param(baselineId).param(baselineId).update();
    }

    /**
     * Keeps the documents of the copied items as they are: the latest kept snapshot by reference, the last update stored
     * after it, and the readable copy with its markdown and drawing; how many. The updates after the snapshot are copied
     * apart ({@link #copyDocumentUpdates}): a later compaction lets the document's own go.
     */
    int copyDocuments(long baselineId) {
        return jdbc.sql("""
                insert into baseline_doc (baseline_id, item_id, snapshot_id, seq, readable, text, markdown, drawing, readable_seq)
                select bi.baseline_id, d.item_id, s.id,
                  coalesce((select max(u.seq) from doc_update u where u.item_id = d.item_id and u.seq > coalesce(s.seq, 0)), s.seq, 0),
                  d.readable, d.text, d.markdown, d.drawing, d.readable_seq
                from baseline_item bi join doc d on d.item_id = bi.item_id
                left join lateral (select x.id, x.seq from doc_snapshot x where x.item_id = d.item_id order by x.seq desc limit 1) s on true
                where bi.baseline_id = ?
                  and (d.readable is not null or s.id is not null or exists (select 1 from doc_update u where u.item_id = d.item_id))""")
                .param(baselineId).update();
    }

    /** The updates each kept document holds after its snapshot. */
    void copyDocumentUpdates(long baselineId) {
        jdbc.sql("""
                insert into baseline_doc_update (baseline_id, item_id, seq, data)
                select bd.baseline_id, u.item_id, u.seq, u.data
                from baseline_doc bd left join doc_snapshot s on s.id = bd.snapshot_id
                join doc_update u on u.item_id = bd.item_id and u.seq > coalesce(s.seq, 0) and u.seq <= bd.seq
                where bd.baseline_id = ?""")
                .param(baselineId).update();
    }

    Map<Long, String> bizNames(long projectId) {
        return names(jdbc.sql("select id, name from biz where project_id = ? order by id").param(projectId));
    }

    Map<Long, String> systemNames(long projectId) {
        return names(jdbc.sql("select id, name from current_system where project_id = ? order by id").param(projectId));
    }

    /** The users the copy names: 담당자, and the values of {@code userFields}. */
    Map<Long, String> userNames(long baselineId, Collection<UserField> userFields) {
        StringBuilder ids = new StringBuilder("select owner_id from baseline_item where baseline_id = ? and owner_id is not null");
        List<Object> params = new ArrayList<>(List.of(baselineId));
        for (UserField f : userFields) {
            ids.append(" union select (fields->>?)::bigint from baseline_item where baseline_id = ? and item_type = ? and jsonb_typeof(fields->?) = 'number'");
            params.addAll(List.of(f.key(), baselineId, f.type().name(), f.key()));
        }
        var spec = jdbc.sql("select id, display_name from app_user where id in (" + ids + ") order by id");
        for (Object p : params) spec = spec.param(p);
        return names(spec);
    }

    private static Map<Long, String> names(JdbcClient.StatementSpec spec) {
        Map<Long, String> out = new LinkedHashMap<>();
        spec.query(rs -> {
            out.put(rs.getLong(1), rs.getString(2));
        });
        return out;
    }

    void finish(long baselineId, int items, int links, int documents, BaselineLabels labels) {
        jdbc.sql("update baseline set item_count = ?, link_count = ?, document_count = ?, labels = ?::jsonb where id = ?")
                .param(items).param(links).param(documents).param(json.writeValueAsString(labels)).param(baselineId).update();
    }

    // ---- 단계

    /** The project's 단계 in order, each with how many baselines stand for it. */
    List<BaselineStage> stages(long projectId) {
        return jdbc.sql("""
                select s.id, s.name, s.position, (select count(*) from baseline b where b.stage_id = s.id) as baselines
                from baseline_stage s where s.project_id = ? order by s.position, s.id""")
                .param(projectId).query((rs, n) -> new BaselineStage(rs.getLong(1), rs.getString(2), rs.getInt(3), rs.getInt(4))).list();
    }

    /** Those names, in order, after the project's 단계; a name it has is left alone. */
    void addStages(long projectId, List<String> names) {
        for (String name : names) {
            jdbc.sql("""
                    insert into baseline_stage (project_id, name, position)
                    values (?, ?, (select coalesce(max(position), 0) + 1 from baseline_stage where project_id = ?)) on conflict do nothing""")
                    .param(projectId).param(name).param(projectId).update();
        }
    }

    /** Last in the list. Throws DuplicateKeyException when the project has a 단계 of that name. */
    long insertStage(long projectId, String name) {
        return jdbc.sql("""
                insert into baseline_stage (project_id, name, position)
                values (?, ?, (select coalesce(max(position), 0) + 1 from baseline_stage where project_id = ?)) returning id""")
                .param(projectId).param(name).param(projectId).query(Long.class).single();
    }

    /** False: the project has no such 단계. Throws DuplicateKeyException on a name another has. */
    boolean renameStage(long projectId, long stageId, String name) {
        return jdbc.sql("update baseline_stage set name = ? where id = ? and project_id = ?").param(name).param(stageId).param(projectId).update() == 1;
    }

    /** False: the project has no such 단계, or a baseline stands for it. */
    boolean deleteUnusedStage(long projectId, long stageId) {
        return jdbc.sql("delete from baseline_stage s where s.id = ? and s.project_id = ? and not exists (select 1 from baseline b where b.stage_id = s.id)")
                .param(stageId).param(projectId).update() == 1;
    }

    // ---- kept documents

    /** The updates that rebuild a document as the baseline kept it, in order: its snapshot, then the rest. Empty: it kept none. */
    List<byte[]> documentState(long baselineId, long itemId) {
        List<byte[]> out = new ArrayList<>();
        jdbc.sql("""
                select s.data, 0 as seq from baseline_doc bd join doc_snapshot s on s.id = bd.snapshot_id where bd.baseline_id = ? and bd.item_id = ?
                union all
                select u.data, u.seq from baseline_doc_update u where u.baseline_id = ? and u.item_id = ?
                order by seq""")
                .param(baselineId).param(itemId).param(baselineId).param(itemId).query(rs -> {
                    out.add(rs.getBytes(1));
                });
        return out;
    }

    // ---- reading

    List<BaselineView> list(long projectId) {
        return jdbc.sql("select " + VIEW_COLS + VIEW_FROM + "where b.project_id = ? order by b.created_at desc, b.id desc").param(projectId)
                .query(this::view).list();
    }

    Optional<BaselineView> find(long projectId, long baselineId) {
        return jdbc.sql("select " + VIEW_COLS + VIEW_FROM + "where b.id = ? and b.project_id = ?").param(baselineId).param(projectId)
                .query(this::view).optional();
    }

    Optional<Long> projectOf(long baselineId) {
        return jdbc.sql("select project_id from baseline where id = ?").param(baselineId).query(Long.class).optional();
    }

    Optional<BaselineLabels> labels(long projectId, long baselineId) {
        return jdbc.sql("select labels::text from baseline where id = ? and project_id = ?").param(baselineId).param(projectId)
                .query(String.class).optional().map(s -> json.readValue(s, BaselineLabels.class));
    }

    /** One type's copied items in list order; a child type's grouped by parent in the parents' order. */
    List<ItemDto> items(long baselineId, ItemType type) {
        if (type.kind() == ItemType.Kind.CHILD) {
            return jdbc.sql("select " + DTO_COLS + " from baseline_item i join baseline_item p on p.baseline_id = i.baseline_id and p.item_id = i.parent_id "
                    + "where i.baseline_id = ? and i.item_type = ? order by p.sort_key, p.item_id, i.sort_key, i.item_id")
                    .param(baselineId).param(type.name()).query(this::dto).list();
        }
        return jdbc.sql("select " + DTO_COLS + " from baseline_item i where i.baseline_id = ? and i.item_type = ? order by i.sort_key, i.item_id")
                .param(baselineId).param(type.name()).query(this::dto).list();
    }

    /** One parent's copied children of the type, in list order. */
    List<ItemDto> children(long baselineId, ItemType type, long parentId) {
        return jdbc.sql("select " + DTO_COLS + " from baseline_item i where i.baseline_id = ? and i.parent_id = ? and i.item_type = ? "
                + "order by i.sort_key, i.item_id").param(baselineId).param(parentId).param(type.name()).query(this::dto).list();
    }

    Optional<ItemDto> item(long baselineId, long itemId) {
        return jdbc.sql("select " + DTO_COLS + " from baseline_item i where i.baseline_id = ? and i.item_id = ?").param(baselineId).param(itemId)
                .query(this::dto).optional();
    }

    /**
     * Copied links with an end of the type, each once: from the type's items, then to them from an item of another type.
     * In link id order: a frozen cell lists its chips in the order the links come.
     */
    List<LinkView> links(long baselineId, ItemType type) {
        return jdbc.sql("""
                select l.link_id, l.link_type, l.from_id, l.to_id, l.attrs::text as attrs
                from baseline_item i join baseline_link l on l.baseline_id = i.baseline_id and l.from_id = i.item_id
                where i.baseline_id = ? and i.item_type = ?
                union all
                select l.link_id, l.link_type, l.from_id, l.to_id, l.attrs::text as attrs
                from baseline_item i join baseline_link l on l.baseline_id = i.baseline_id and l.to_id = i.item_id
                  join baseline_item f on f.baseline_id = l.baseline_id and f.item_id = l.from_id
                where i.baseline_id = ? and i.item_type = ? and f.item_type <> i.item_type""")
                .param(baselineId).param(type.name()).param(baselineId).param(type.name())
                .query((rs, n) -> new LinkView(rs.getLong("link_id"), LinkType.valueOf(rs.getString("link_type")), rs.getLong("from_id"),
                        rs.getLong("to_id"), mapReader.readValue(rs.getString("attrs"))))
                .list().stream().sorted(Comparator.comparingLong(LinkView::id)).toList();
    }

    /** Code and name of the copied items among {@code ids}. */
    List<ItemLabel> labels(long baselineId, Collection<Long> ids) {
        if (ids.isEmpty()) return List.of();
        return jdbc.sql("select item_id, item_type, code, name from baseline_item where baseline_id = ? and item_id = any(?)")
                .param(baselineId).param(ids.toArray(Long[]::new))
                .query((rs, n) -> new ItemLabel(rs.getLong(1), ItemType.valueOf(rs.getString(2)), rs.getString(3), rs.getString(4))).list();
    }

    void delete(long baselineId) {
        jdbc.sql("delete from baseline where id = ?").param(baselineId).update();
    }

    // ---- the live side of a comparison

    Optional<Long> itemProject(long itemId) {
        return jdbc.sql("select project_id from item where id = ?").param(itemId).query(Long.class).optional();
    }

    /** The item when it is live (and its parent, for a child). */
    Optional<ItemDto> liveItem(long itemId) {
        return jdbc.sql("select i.id, i.item_type, i.code, i.name, i.biz_id, i.system_id, i.origin, i.owner_id, i.status, i.parent_id, i.sort_key, "
                + "i.fields::text as fields, i.version, i.created_by, i.updated_by, i.updated_at from " + LiveItems.FROM
                + " where i.id = ? and i.deleted_at is null and p.id is null")
                .param(itemId).query(this::dto).optional();
    }

    // ---- two points of a list (a baseline's copy, or null: the live tables)

    /** One item at both points: {@code older} null when it was added between them, {@code newer} null when it went. */
    record ItemPair(ItemDto older, ItemDto newer) {}

    /**
     * A document as one point holds it. {@code readable}: its readable copy's doc as JSON (null: none came);
     * {@code drawing}: the drawing a copy saw (null: no copy has said); {@code seq}: the last update it holds.
     */
    record DocSide(String readable, String drawing, long seq) {}

    /** A document at both points; a side is null when that point holds no document of the item. */
    record DocPair(long itemId, DocSide older, DocSide newer) {}

    private static final String SIDE_COLS = "id, item_type, code, name, biz_id, system_id, origin, owner_id, status, parent_id, sort_key, fields, version, "
            + "created_by, updated_by, updated_at";
    private static final String LIVE_OF_TYPE = LiveItems.WHERE + " and i.item_type = ?";

    /** The type's items at a point, in {@link #SIDE_COLS}; binds {@link #params}. */
    private static String itemsAt(Long baselineId) {
        if (baselineId != null) {
            return "select item_id as " + SIDE_COLS + " from baseline_item where baseline_id = ? and item_type = ?";
        }
        return "select i.id, i.item_type, i.code, i.name, i.biz_id, i.system_id, i.origin, i.owner_id, i.status, i.parent_id, i.sort_key, i.fields, "
                + "i.version, i.created_by, i.updated_by, i.updated_at from " + LiveItems.FROM + " where " + LIVE_OF_TYPE;
    }

    /** The type's documents at a point: item_id, readable, drawing, seq; binds {@link #params}. */
    private static String docsAt(Long baselineId) {
        if (baselineId != null) {
            return "select bd.item_id, bd.readable, bd.drawing, bd.seq from baseline_doc bd join baseline_item bi on bi.baseline_id = bd.baseline_id "
                    + "and bi.item_id = bd.item_id where bd.baseline_id = ? and bi.item_type = ?";
        }
        return "select d.item_id, d.readable, d.drawing, " + LIVE_HEAD + " as seq from doc d join " + LiveItems.FROM + " on i.id = d.item_id where "
                + LIVE_OF_TYPE;
    }

    /** The last update stored of document {@code d}: the newest update, else the newest snapshot's. */
    private static final String LIVE_HEAD = "coalesce((select max(u.seq) from doc_update u where u.item_id = d.item_id), "
            + "(select max(s.seq) from doc_snapshot s where s.item_id = d.item_id), 0)";

    private static List<Object> params(Long baselineId, long projectId, ItemType type) {
        return List.of(baselineId != null ? baselineId : projectId, type.name());
    }

    private static String prefixed(String alias) {
        StringBuilder b = new StringBuilder();
        for (String c : SIDE_COLS.split(", ")) {
            if (!b.isEmpty()) b.append(", ");
            b.append(alias).append('.').append(c).append(c.equals("fields") ? "::text" : "").append(" as ").append(alias).append('_').append(c);
        }
        return b.toString();
    }

    /**
     * The type's items that differ between two points, or are at only one: a core cell or the fields JSON differ (a rich
     * text only restyled is among them; the caller compares by text).
     */
    List<ItemPair> differingItems(long projectId, ItemType type, Long older, Long newer) {
        var spec = jdbc.sql("select " + prefixed("a") + ", " + prefixed("b") + " from (" + itemsAt(older) + ") a full join (" + itemsAt(newer)
                + ") b on b.id = a.id where a.id is null or b.id is null"
                + " or (a.code, a.name, a.biz_id, a.system_id, a.origin, a.owner_id, a.status)"
                + " is distinct from (b.code, b.name, b.biz_id, b.system_id, b.origin, b.owner_id, b.status) or a.fields <> b.fields");
        for (Object p : params(older, projectId, type)) spec = spec.param(p);
        for (Object p : params(newer, projectId, type)) spec = spec.param(p);
        return spec.query((rs, n) -> new ItemPair(dto(rs, "a_"), dto(rs, "b_"))).list();
    }

    /** The type's documents whose readable copy, drawing or last update differ between two points, or that are at only one. */
    List<DocPair> differingDocuments(long projectId, ItemType type, Long older, Long newer) {
        var spec = jdbc.sql("""
                select coalesce(a.item_id, b.item_id) as item_id,
                  a.item_id is not null as a_has, a.readable::text as a_readable, a.drawing::text as a_drawing, a.seq as a_seq,
                  b.item_id is not null as b_has, b.readable::text as b_readable, b.drawing::text as b_drawing, b.seq as b_seq
                from (""" + docsAt(older) + ") a full join (" + docsAt(newer) + """
                ) b on b.item_id = a.item_id
                where a.item_id is null or b.item_id is null or a.readable is distinct from b.readable or a.drawing is distinct from b.drawing
                  or a.seq <> b.seq""");
        for (Object p : params(older, projectId, type)) spec = spec.param(p);
        for (Object p : params(newer, projectId, type)) spec = spec.param(p);
        return spec.query((rs, n) -> new DocPair(rs.getLong("item_id"), docSide(rs, "a_"), docSide(rs, "b_"))).list();
    }

    private static DocSide docSide(ResultSet rs, String prefix) throws SQLException {
        if (!rs.getBoolean(prefix + "has")) return null;
        return new DocSide(rs.getString(prefix + "readable"), rs.getString(prefix + "drawing"), rs.getLong(prefix + "seq"));
    }

    /** The item's document as the baseline kept it. */
    Optional<DocSide> keptDocument(long baselineId, long itemId) {
        return jdbc.sql("select readable::text, drawing::text, seq from baseline_doc where baseline_id = ? and item_id = ?")
                .param(baselineId).param(itemId).query((rs, n) -> new DocSide(rs.getString(1), rs.getString(2), rs.getLong(3))).optional();
    }

    /** The item's document as it is now. */
    Optional<DocSide> liveDocument(long itemId) {
        return jdbc.sql("select d.readable::text, d.drawing::text, " + LIVE_HEAD + " from doc d where d.item_id = ?").param(itemId)
                .query((rs, n) -> new DocSide(rs.getString(1), rs.getString(2), rs.getLong(3))).optional();
    }
}
