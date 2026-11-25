package req.baseline;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.link.ItemRef;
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

    private static final String VIEW_COLS = "b.id, b.name, b.created_by, u.display_name, b.created_at, b.item_count, b.link_count";
    private static final String VIEW_FROM = " from baseline b join app_user u on u.id = b.created_by ";
    private static final String COPY_COLS = "item_type, code, name, biz_id, system_id, origin, owner_id, status, parent_id, sort_key, fields, version, "
            + "created_by, updated_by, updated_at";
    private static final String COPY_FROM_ITEM = "i.item_type, i.code, i.name, i.biz_id, i.system_id, i.origin, i.owner_id, i.status, i.parent_id, "
            + "i.sort_key, i.fields, i.version, i.created_by, i.updated_by, i.updated_at";
    private static final String DTO_COLS = "i.item_id as id, i.item_type, i.code, i.name, i.biz_id, i.system_id, i.origin, i.owner_id, i.status, "
            + "i.parent_id, i.sort_key, i.fields::text as fields, i.version, i.created_by, i.updated_by, i.updated_at";
    private static final String REF_COLS = "%1$s.item_id as %1$s_id, %1$s.item_type as %1$s_type, %1$s.code as %1$s_code, %1$s.name as %1$s_name, "
            + "%1$s.origin as %1$s_origin, %1$s.status as %1$s_status, %1$s.biz_id as %1$s_biz";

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
        return new BaselineView(rs.getLong("id"), rs.getString("name"), new BaselineView.UserRef(rs.getLong("created_by"), rs.getString("display_name")),
                instant(rs, "created_at"), rs.getInt("item_count"), rs.getInt("link_count"));
    }

    private ItemDto dto(ResultSet rs, int n) throws SQLException {
        Map<String, Object> fields = mapReader.readValue(rs.getString("fields"));
        return new ItemDto(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"),
                rs.getObject("biz_id", Long.class), rs.getObject("system_id", Long.class), rs.getString("origin"),
                rs.getObject("owner_id", Long.class), rs.getString("status"), rs.getObject("parent_id", Long.class), rs.getString("sort_key"),
                fields, rs.getLong("version"), rs.getLong("created_by"), rs.getLong("updated_by"), instant(rs, "updated_at"));
    }

    private static ItemRef ref(ResultSet rs, String alias) throws SQLException {
        return new ItemRef(rs.getLong(alias + "_id"), ItemType.valueOf(rs.getString(alias + "_type")), rs.getString(alias + "_code"),
                rs.getString(alias + "_name"), rs.getString(alias + "_origin"), rs.getString(alias + "_status"), rs.getObject(alias + "_biz", Long.class));
    }

    // ---- taking one

    boolean projectExists(long projectId) {
        return jdbc.sql("select exists (select 1 from project where id = ?)").param(projectId).query(Boolean.class).single();
    }

    /** Throws DuplicateKeyException when the project has a baseline of that name. */
    long insert(long projectId, String name, long userId, Instant at) {
        return jdbc.sql("insert into baseline (project_id, name, created_by, created_at, item_count, link_count, labels) "
                + "values (?, ?, ?, ?, 0, 0, '{}') returning id")
                .param(projectId).param(name).param(userId).param(at.atOffset(ZoneOffset.UTC)).query(Long.class).single();
    }

    /** Copies the project's live items (a child's parent live too); how many. */
    int copyItems(long baselineId, long projectId) {
        return jdbc.sql("insert into baseline_item (baseline_id, item_id, " + COPY_COLS + ") select ?, i.id, " + COPY_FROM_ITEM
                + " from " + LiveItems.FROM + " where " + LiveItems.WHERE)
                .param(baselineId).param(projectId).update();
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

    void finish(long baselineId, int items, int links, BaselineLabels labels) {
        jdbc.sql("update baseline set item_count = ?, link_count = ?, labels = ?::jsonb where id = ?")
                .param(items).param(links).param(json.writeValueAsString(labels)).param(baselineId).update();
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

    Optional<ItemDto> item(long baselineId, long itemId) {
        return jdbc.sql("select " + DTO_COLS + " from baseline_item i where i.baseline_id = ? and i.item_id = ?").param(baselineId).param(itemId)
                .query(this::dto).optional();
    }

    /** Copied links with an end of the type: two index-driven branches, so a link with both ends of the type comes once. */
    List<LinkView> links(long baselineId, ItemType type) {
        return jdbc.sql("select l.link_id, l.link_type, l.attrs::text as attrs, " + REF_COLS.formatted("f") + ", " + REF_COLS.formatted("t") + """
                 from baseline_link l
                join baseline_item f on f.baseline_id = l.baseline_id and f.item_id = l.from_id
                join baseline_item t on t.baseline_id = l.baseline_id and t.item_id = l.to_id
                where l.baseline_id = ? and l.link_id in (
                  select l2.link_id from baseline_item i join baseline_link l2 on l2.baseline_id = i.baseline_id and l2.from_id = i.item_id
                    where i.baseline_id = ? and i.item_type = ?
                  union
                  select l3.link_id from baseline_item i join baseline_link l3 on l3.baseline_id = i.baseline_id and l3.to_id = i.item_id
                    where i.baseline_id = ? and i.item_type = ?)
                order by l.link_id""").param(baselineId).param(baselineId).param(type.name()).param(baselineId).param(type.name())
                .query((rs, n) -> new LinkView(rs.getLong("link_id"), LinkType.valueOf(rs.getString("link_type")), ref(rs, "f"), ref(rs, "t"),
                        mapReader.readValue(rs.getString("attrs"))))
                .list();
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
                + " where i.id = ? and i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)")
                .param(itemId).query(this::dto).optional();
    }
}
