package req.item;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.sql.Types;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.SqlParameterValue;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.link.ItemRef;
import req.meta.ItemType;
import tools.jackson.core.StreamWriteFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.ObjectReader;
import tools.jackson.databind.ObjectWriter;
import tools.jackson.databind.json.JsonMapper;

/** SQL for item, code_seq and item_history. JSON values keep exact decimals both ways. */
@Repository
public class ItemRepository {

    /** One history row to write; values are canonical Java values (written as JSON). {@code cause}: null for a person's own edit. */
    record HistoryRow(long itemId, String op, String field, Object oldValue, Object newValue, String cause) {}

    private static final String DTO_COLS = "i.id, i.item_type, i.code, i.name, i.biz_id, i.system_id, i.origin, i.owner_ids, i.status, "
            + "i.parent_id, i.sort_key, i.fields::text as fields, i.version, i.created_by, i.updated_by, i.updated_at, i.owner_item_id, i.owner_seq, "
            + "i.owner_part_id";
    private static final String ROW_COLS = DTO_COLS + ", i.project_id, i.deleted_at";
    private static final String HISTORY_COLS = "h.id, h.item_id, h.batch_id, h.changed_by, u.display_name, h.changed_at, h.op, h.field, "
            + "h.old_value::text as old_value, h.new_value::text as new_value, h.cause, h.edits";
    private static final String HISTORY_FROM = " from item_history h join app_user u on u.id = h.changed_by ";

    private final JdbcClient jdbc;
    private final ObjectReader valueReader;
    private final ObjectReader mapReader;
    private final ObjectWriter writer;

    public ItemRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.valueReader = json.readerFor(Object.class).with(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS);
        this.mapReader = json.readerFor(Map.class).with(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS);
        this.writer = json.writer().with(StreamWriteFeature.WRITE_BIGDECIMAL_AS_PLAIN);
    }

    String toJson(Object v) {
        return v == null ? null : writer.writeValueAsString(v);
    }

    private Object fromJson(String s) {
        return s == null ? null : valueReader.readValue(s);
    }

    private static OffsetDateTime utc(Instant t) {
        return t.atOffset(ZoneOffset.UTC);
    }

    private static Instant instant(ResultSet rs, String col) throws SQLException {
        OffsetDateTime t = rs.getObject(col, OffsetDateTime.class);
        return t == null ? null : t.toInstant();
    }

    /** A typed bigint parameter, so a null needs no parameter-metadata round trip. */
    private static SqlParameterValue bigint(Long v) {
        return new SqlParameterValue(Types.BIGINT, v);
    }

    private static Long[] longs(Collection<Long> c) {
        return c.toArray(Long[]::new);
    }

    private ItemDto dto(ResultSet rs, int n) throws SQLException {
        Map<String, Object> fields = mapReader.readValue(rs.getString("fields"));
        return new ItemDto(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"),
                rs.getObject("biz_id", Long.class), rs.getObject("system_id", Long.class), rs.getString("origin"),
                longs(rs, "owner_ids"), rs.getString("status"), rs.getObject("parent_id", Long.class), rs.getString("sort_key"),
                fields, rs.getLong("version"), rs.getLong("created_by"), rs.getLong("updated_by"), instant(rs, "updated_at"),
                rs.getObject("owner_item_id", Long.class), rs.getObject("owner_seq", Integer.class), rs.getObject("owner_part_id", Long.class));
    }

    /** A bigint[] column as a list; empty for none. */
    public static List<Long> longs(ResultSet rs, String column) throws SQLException {
        java.sql.Array a = rs.getArray(column);
        if (a == null) return List.of();
        try {
            return List.of((Long[]) a.getArray());
        } finally {
            a.free();
        }
    }

    private ItemRow row(ResultSet rs, int n) throws SQLException {
        ItemRow r = ItemRow.of(dto(rs, n));
        r.projectId = rs.getLong("project_id");
        r.deletedAt = instant(rs, "deleted_at");
        return r;
    }

    // ---- locks

    /** Locks the items and the children of {@code parentIds} (live or deleted) of the project, in ascending id order. */
    List<ItemRow> lock(long projectId, Collection<Long> ids, Collection<Long> parentIds) {
        if (ids.isEmpty() && parentIds.isEmpty()) return List.of();
        return jdbc.sql("select " + ROW_COLS + " from item i where i.project_id = ? and (i.id = any(?) or i.parent_id = any(?)) "
                + "order by i.id for update").param(projectId).param(longs(ids)).param(longs(parentIds)).query(this::row).list();
    }

    /** All children of the item, live or deleted, locked (the batch already holds them or created them). */
    List<ItemRow> lockChildren(long parentId) {
        return jdbc.sql("select " + ROW_COLS + " from item i where i.parent_id = ? order by i.id for update").param(parentId)
                .query(this::row).list();
    }

    /** Children deleted by the batch that deleted their parent, locked. */
    List<ItemRow> lockChildrenDeletedIn(long parentId, UUID batchId) {
        return jdbc.sql("select " + ROW_COLS + " from item i where i.parent_id = ? and i.deleted_at is not null and exists "
                + "(select 1 from item_history h where h.item_id = i.id and h.op = 'DELETE' and h.batch_id = ?) order by i.id for update")
                .param(parentId).param(batchId).query(this::row).list();
    }

    /** A 소속 as a batch checks it: what it is, where, whether live, and its code (the start of a 명세's alias). */
    record OwnerRow(long id, ItemType type, long projectId, Long parentId, String code, boolean deleted) {}

    /** Those of {@code ids} that exist, live or deleted. */
    List<OwnerRow> ownerRows(Collection<Long> ids) {
        if (ids.isEmpty()) return List.of();
        return jdbc.sql("select id, item_type, project_id, parent_id, code, deleted_at is not null from item where id = any(?)").param(longs(ids))
                .query((rs, n) -> new OwnerRow(rs.getLong(1), ItemType.valueOf(rs.getString(2)), rs.getLong(3), rs.getObject(4, Long.class),
                        rs.getString(5), rs.getBoolean(6)))
                .list();
    }

    /** The highest number given under the 소속, deleted 명세 included so a restored one keeps its own; 0 for none. */
    int lastOwnerSeq(long ownerId) {
        return jdbc.sql("select coalesce(max(owner_seq), 0) from item where owner_item_id = ?").param(ownerId).query(Integer.class).single();
    }

    /** Serializes writers of one list's codes and sort keys until the transaction ends. */
    void lockList(String key) {
        jdbc.sql("select pg_advisory_xact_lock(hashtextextended(?, 0))").param(key).query((rs, n) -> 1).list();
    }

    /** Locks the type's counter row (created at 1 when missing) until the transaction ends; the value it will hand out next. */
    long lockCodeSeq(long projectId, ItemType type) {
        return jdbc.sql("""
                insert into code_seq (project_id, item_type, next_value) values (?, ?, 1)
                on conflict (project_id, item_type) do update set next_value = code_seq.next_value returning next_value""")
                .param(projectId).param(type.name()).query(Long.class).single();
    }

    /** Stores the value the type's counter hands out next; the caller holds the row's lock ({@link #lockCodeSeq}). */
    void setCodeSeq(long projectId, ItemType type, long nextValue) {
        jdbc.sql("update code_seq set next_value = ? where project_id = ? and item_type = ?").param(nextValue).param(projectId)
                .param(type.name()).update();
    }

    // ---- checks

    /** A live item other than {@code excludeId} already has the code: per type for top-level items, per parent for children. */
    boolean codeTaken(long projectId, ItemType type, Long parentId, String code, Long excludeId) {
        long other = excludeId == null ? 0 : excludeId;
        if (parentId == null) {
            return jdbc.sql("select exists (select 1 from item where project_id = ? and item_type = ? and parent_id is null and code = ? "
                    + "and deleted_at is null and id <> ?)").param(projectId).param(type.name()).param(code).param(other)
                    .query(Boolean.class).single();
        }
        return jdbc.sql("select exists (select 1 from item where parent_id = ? and code = ? and deleted_at is null and id <> ?)")
                .param(parentId).param(code).param(other).query(Boolean.class).single();
    }

    /** The codes of the live items {@link #codeTaken} compares with: per type for top-level items, per parent for children. */
    Set<String> liveCodes(long projectId, ItemType type, Long parentId) {
        var spec = parentId == null
                ? jdbc.sql("select code from item where project_id = ? and item_type = ? and parent_id is null and deleted_at is null")
                        .param(projectId).param(type.name())
                : jdbc.sql("select code from item where parent_id = ? and deleted_at is null").param(parentId);
        return new HashSet<>(spec.query(String.class).list());
    }

    /** Those of {@code codes} that a live item of the scope has, as {@link #liveCodes} would: one probe of the unique index. */
    Set<String> liveCodesAmong(long projectId, ItemType type, Long parentId, Collection<String> codes) {
        String[] among = codes.toArray(String[]::new);
        var spec = parentId == null
                ? jdbc.sql("select code from item where project_id = ? and item_type = ? and parent_id is null and deleted_at is null "
                        + "and code = any(?)").param(projectId).param(type.name()).param(among)
                : jdbc.sql("select code from item where parent_id = ? and deleted_at is null and code = any(?)").param(parentId).param(among);
        return new HashSet<>(spec.query(String.class).list());
    }

    boolean live(long id) {
        return jdbc.sql("select exists (select 1 from item where id = ? and deleted_at is null)").param(id).query(Boolean.class).single();
    }

    /** Those of the items whose document has text, as 문서화 미완료 reads it (LiveItems.undocumented). */
    Set<Long> documentsWritten(Collection<Long> ids) {
        if (ids.isEmpty()) return Set.of();
        return new HashSet<>(jdbc.sql("select item_id from doc where item_id = any(?) and text <> ''").param(ids.toArray(Long[]::new))
                .query(Long.class).list());
    }

    boolean liveTopItem(long projectId, ItemType type, long id) {
        return jdbc.sql("select exists (select 1 from item where id = ? and project_id = ? and item_type = ? and parent_id is null "
                + "and deleted_at is null)").param(id).param(projectId).param(type.name()).query(Boolean.class).single();
    }

    /** Null when the 업무 is not in the project, otherwise whether it is active. */
    Boolean bizActive(long projectId, long bizId) {
        return jdbc.sql("select active from biz where id = ? and project_id = ?").param(bizId).param(projectId).query(Boolean.class)
                .optional().orElse(null);
    }

    boolean systemInProject(long projectId, long systemId) {
        return jdbc.sql("select exists (select 1 from current_system where id = ? and project_id = ?)").param(systemId).param(projectId)
                .query(Boolean.class).single();
    }

    boolean activeUser(long userId) {
        return jdbc.sql("select exists (select 1 from app_user where id = ? and active)").param(userId).query(Boolean.class).single();
    }

    /** Whether every id is a file of the item; a removed one counts (restoring it brings its picture back). */
    boolean itemFiles(long itemId, Collection<Long> attachmentIds) {
        return jdbc.sql("select count(*) from attachment where item_id = ? and id = any(?)")
                .param(itemId).param(longs(attachmentIds)).query(Long.class).single() == attachmentIds.size();
    }

    /** The user's first active 업무 in the project by sort_key, or null. */
    Long defaultBiz(long userId, long projectId) {
        return jdbc.sql("""
                select b.id from user_biz ub join biz b on b.id = ub.biz_id
                where ub.user_id = ? and b.project_id = ? and b.active order by b.sort_key, b.id limit 1""")
                .param(userId).param(projectId).query(Long.class).optional().orElse(null);
    }

    // ---- sort keys (live rows of one list: project, type, parent)

    private record Scope(String sql, List<Object> params) {
        Scope plus(String more, Object... values) {
            var p = new ArrayList<>(params);
            p.addAll(List.of(values));
            return new Scope(sql + more, p);
        }
    }

    private static Scope scope(long projectId, ItemType type, Long parentId) {
        return parentId == null
                ? new Scope("project_id = ? and item_type = ? and parent_id is null and deleted_at is null", List.of(projectId, type.name()))
                : new Scope("project_id = ? and item_type = ? and parent_id = ? and deleted_at is null",
                        List.of(projectId, type.name(), parentId));
    }

    private Optional<String> sortKey(Scope s) {
        return jdbc.sql("select sort_key from item where " + s.sql()).params(s.params()).query(String.class).optional();
    }

    Optional<String> liveSortKey(long projectId, ItemType type, Long parentId, long id) {
        return sortKey(scope(projectId, type, parentId).plus(" and id = ?", id));
    }

    /** A live item of the list other than {@code excludeId} already has the key. */
    boolean sortKeyTaken(long projectId, ItemType type, Long parentId, String key, long excludeId) {
        return sortKey(scope(projectId, type, parentId).plus(" and sort_key = ? and id <> ? limit 1", key, excludeId)).isPresent();
    }

    String lastSortKey(long projectId, ItemType type, Long parentId) {
        return sortKey(scope(projectId, type, parentId).plus(" order by sort_key desc limit 1")).orElse(null);
    }

    String firstSortKey(long projectId, ItemType type, Long parentId, long excludeId) {
        return sortKey(scope(projectId, type, parentId).plus(" and id <> ? order by sort_key limit 1", excludeId)).orElse(null);
    }

    /** The smallest key strictly after {@code after}, ignoring {@code excludeId}. */
    String nextSortKey(long projectId, ItemType type, Long parentId, String after, long excludeId) {
        return sortKey(scope(projectId, type, parentId).plus(" and sort_key > ? and id <> ? order by sort_key limit 1", after, excludeId))
                .orElse(null);
    }

    // ---- writes

    /**
     * Inserts the rows in order, one statement per run of top-level or of child rows (so ids follow the order), and gives
     * their new ids in the same order: null for a row whose code a live item in its scope already has. No two rows may share
     * a code in one scope.
     */
    List<Long> insert(List<ItemRow> rows, List<String> searchTexts, Instant now) {
        List<Long> ids = new ArrayList<>(rows.size());
        int from = 0;
        while (from < rows.size()) {
            boolean children = rows.get(from).parentId != null;
            int to = from + 1;
            while (to < rows.size() && (rows.get(to).parentId != null) == children) to++;
            ids.addAll(insertRun(rows.subList(from, to), searchTexts.subList(from, to), now, children));
            from = to;
        }
        return ids;
    }

    private List<Long> insertRun(List<ItemRow> rows, List<String> searchTexts, Instant now, boolean children) {
        int n = rows.size();
        Long[] projects = new Long[n];
        String[] types = new String[n];
        String[] codes = new String[n];
        String[] names = new String[n];
        Long[] bizs = new Long[n];
        Long[] systems = new Long[n];
        String[] origins = new String[n];
        String[] owners = new String[n];
        String[] statuses = new String[n];
        Long[] parents = new Long[n];
        String[] sortKeys = new String[n];
        String[] fields = new String[n];
        Long[] creators = new Long[n];
        Long[] ownerItems = new Long[n];
        Integer[] ownerSeqs = new Integer[n];
        Long[] ownerParts = new Long[n];
        for (int i = 0; i < n; i++) {
            ItemRow r = rows.get(i);
            projects[i] = r.projectId;
            types[i] = r.type.name();
            codes[i] = r.code;
            names[i] = r.name;
            bizs[i] = r.bizId;
            systems[i] = r.systemId;
            origins[i] = r.origin;
            owners[i] = ItemRow.arrayLiteral(r.ownerIds);
            statuses[i] = r.status;
            parents[i] = r.parentId;
            sortKeys[i] = r.sortKey;
            fields[i] = toJson(r.fields);
            creators[i] = r.createdBy;
            ownerItems[i] = r.ownerItemId;
            ownerSeqs[i] = r.ownerSeq;
            ownerParts[i] = r.ownerPartId;
        }
        String conflict = children
                ? "on conflict (parent_id, code) where parent_id is not null and deleted_at is null do nothing"
                : "on conflict (project_id, item_type, code) where parent_id is null and deleted_at is null do nothing";
        OffsetDateTime at = utc(now);
        Map<String, Long> inserted = new HashMap<>();
        jdbc.sql("""
                insert into item (project_id, item_type, code, name, biz_id, system_id, origin, owner_ids, status, parent_id, sort_key, fields,
                  search_text, created_by, created_at, updated_by, updated_at, owner_item_id, owner_seq, owner_part_id)
                select t.project_id, t.item_type, t.code, t.name, t.biz_id, t.system_id, t.origin, t.owner_ids::bigint[], t.status, t.parent_id,
                  t.sort_key, t.fields::jsonb, t.search_text, t.created_by, ?, t.created_by, ?, t.owner_item_id, t.owner_seq, t.owner_part_id
                from unnest(?::bigint[], ?::text[], ?::text[], ?::text[], ?::bigint[], ?::bigint[], ?::text[], ?::text[], ?::text[],
                  ?::bigint[], ?::text[], ?::text[], ?::text[], ?::bigint[], ?::bigint[], ?::int[], ?::bigint[]) with ordinality
                  as t(project_id, item_type, code, name, biz_id, system_id, origin, owner_ids, status, parent_id, sort_key, fields,
                    search_text, created_by, owner_item_id, owner_seq, owner_part_id, ord)
                order by t.ord
                """ + conflict + " returning id, item_type, parent_id, code")
                .param(at).param(at).param(projects).param(types).param(codes).param(names).param(bizs).param(systems).param(origins)
                .param(owners).param(statuses).param(parents).param(sortKeys).param(fields).param(searchTexts.toArray(String[]::new))
                .param(creators).param(ownerItems).param(ownerSeqs).param(ownerParts)
                .query((rs, i) -> {
                    inserted.put(codeKey(rs.getString("item_type"), (Long) rs.getObject("parent_id", Long.class), rs.getString("code")),
                            rs.getLong("id"));
                    return null;
                }).list();
        List<Long> ids = new ArrayList<>(n);
        for (ItemRow r : rows) ids.add(inserted.get(codeKey(r.type.name(), r.parentId, r.code)));
        return ids;
    }

    /** A code in its uniqueness scope: the type for top-level items, the parent for children. */
    private static String codeKey(String type, Long parentId, String code) {
        return (parentId == null ? type : "#" + parentId) + ":" + code;
    }

    /** One core column; the column name comes from the closed {@link FieldAddress.Core} set. */
    void setCore(long id, FieldAddress.Core c, Object value, String searchText, long userId, Instant now) {
        Object v = switch (c) {
            case BIZ, SYSTEM, OWNER_ITEM, OWNER_PART -> bigint((Long) value);
            case OWNER -> ItemRow.arrayLiteral(ItemRow.ids(value));
            case OWNER_SEQ -> new SqlParameterValue(Types.INTEGER, value);
            default -> value;
        };
        jdbc.sql("update item set " + c.column + " = ?" + (c == FieldAddress.Core.OWNER ? "::bigint[]" : "") + ", search_text = ?, version = version + 1, updated_by = ?, updated_at = ? where id = ?")
                .param(v).param(searchText).param(userId).param(utc(now)).param(id).update();
    }

    /** One template value: {@code jsonb_set} of the key, or removal of the key for null. */
    void setField(long id, String key, Object value, String searchText, long userId, Instant now) {
        var spec = value == null
                ? jdbc.sql("update item set fields = fields - ?::text, search_text = ?, version = version + 1, updated_by = ?, updated_at = ? "
                        + "where id = ?").param(key)
                : jdbc.sql("update item set fields = jsonb_set(fields, array[?::text], ?::jsonb), search_text = ?, version = version + 1, "
                        + "updated_by = ?, updated_at = ? where id = ?").param(key).param(toJson(value));
        spec.param(searchText).param(userId).param(utc(now)).param(id).update();
    }

    /**
     * One row's cell writes not yet in the database: the core columns and template keys they changed (written with the
     * row's values; a key the row no longer has is removed), how many cells that was, and the row's search text after them.
     */
    record CellWrites(ItemRow row, Set<FieldAddress.Core> columns, Set<String> keys, int cells, String searchText) {}

    /** Rows per statement of {@link #updateCells}. */
    static final int UPDATE_ROWS = 1_000;

    /**
     * Writes the rows' cells as {@link #setCore} and {@link #setField} would one at a time: only those columns and keys,
     * {@code version} up by one per cell. One statement per set of columns written, per {@link #UPDATE_ROWS} rows; each
     * column's values go as one array, so the number of bind parameters does not grow with the rows.
     */
    void updateCells(Collection<CellWrites> writes, long userId, Instant now) {
        Map<String, List<CellWrites>> byShape = new LinkedHashMap<>();
        for (CellWrites w : writes) byShape.computeIfAbsent(w.columns() + (w.keys().isEmpty() ? "" : "+fields"), k -> new ArrayList<>()).add(w);
        for (List<CellWrites> same : byShape.values()) {
            for (int from = 0; from < same.size(); from += UPDATE_ROWS) {
                updateRun(same.subList(from, Math.min(from + UPDATE_ROWS, same.size())), userId, now);
            }
        }
    }

    /** Rows that write the same columns. */
    private void updateRun(List<CellWrites> run, long userId, Instant now) {
        int n = run.size();
        StringBuilder set = new StringBuilder();
        StringBuilder arrays = new StringBuilder("?::bigint[]");
        StringBuilder names = new StringBuilder("id");
        List<Object> values = new ArrayList<>();
        Long[] ids = new Long[n];
        for (int i = 0; i < n; i++) ids[i] = run.get(i).row().id;
        values.add(ids);
        for (FieldAddress.Core c : run.get(0).columns()) {
            boolean ref = c == FieldAddress.Core.BIZ || c == FieldAddress.Core.SYSTEM || c == FieldAddress.Core.OWNER_ITEM
                    || c == FieldAddress.Core.OWNER_PART;
            boolean number = c == FieldAddress.Core.OWNER_SEQ;
            Object[] column = ref ? new Long[n] : number ? new Integer[n] : new String[n];
            for (int i = 0; i < n; i++) column[i] = run.get(i).row().column(c);
            set.append(c.column).append(" = v.").append(c.column).append(c == FieldAddress.Core.OWNER ? "::bigint[], " : ", ");
            arrays.append(ref ? ", ?::bigint[]" : number ? ", ?::int[]" : ", ?::text[]");
            names.append(", ").append(c.column);
            values.add(column);
        }
        if (!run.get(0).keys().isEmpty()) {
            String[] patches = new String[n];
            String[] removed = new String[n];
            for (int i = 0; i < n; i++) {
                CellWrites w = run.get(i);
                Map<String, Object> patch = new LinkedHashMap<>();
                List<String> gone = new ArrayList<>();
                for (String key : w.keys()) {
                    Object v = w.row().fields.get(key);
                    if (v == null) gone.add(key);
                    else patch.put(key, v);
                }
                patches[i] = toJson(patch);
                removed[i] = textArray(gone);
            }
            set.append("fields = (item.fields - v.removed::text[]) || v.patch::jsonb, ");
            arrays.append(", ?::text[], ?::text[]");
            names.append(", patch, removed");
            values.add(patches);
            values.add(removed);
        }
        String[] searchTexts = new String[n];
        Integer[] cells = new Integer[n];
        for (int i = 0; i < n; i++) {
            searchTexts[i] = run.get(i).searchText();
            cells[i] = run.get(i).cells();
        }
        values.add(searchTexts);
        values.add(cells);
        var spec = jdbc.sql("update item set " + set + "search_text = v.search_text, version = item.version + v.cells, updated_by = ?, "
                + "updated_at = ? from unnest(" + arrays + ", ?::text[], ?::int[]) as v(" + names + ", search_text, cells) where item.id = v.id")
                .param(userId).param(utc(now));
        for (Object v : values) spec = spec.param(v);
        spec.update();
    }

    /** A text[] literal of the strings. */
    private static String textArray(List<String> s) {
        StringBuilder b = new StringBuilder("{");
        for (String x : s) {
            if (b.length() > 1) b.append(',');
            b.append('"').append(x.replace("\\", "\\\\").replace("\"", "\\\"")).append('"');
        }
        return b.append('}').toString();
    }

    /** Until the transaction ends, a wait for any one lock longer than this fails with 55P03 (lock_not_available). */
    void lockTimeout(Duration wait) {
        jdbc.sql("select set_config('lock_timeout', ?, true)").param(Math.max(1, wait.toMillis()) + "ms").query(String.class).single();
    }

    void setSortKey(long id, String sortKey, long userId, Instant now) {
        jdbc.sql("update item set sort_key = ?, version = version + 1, updated_by = ?, updated_at = ? where id = ?")
                .param(sortKey).param(userId).param(utc(now)).param(id).update();
    }

    /** Soft delete ({@code deletedAt} set) or restore (null). */
    void setDeleted(long id, Instant deletedAt, long userId, Instant now) {
        Object d = deletedAt == null ? new SqlParameterValue(Types.TIMESTAMP_WITH_TIMEZONE, null) : utc(deletedAt);
        jdbc.sql("update item set deleted_at = ?, version = version + 1, updated_by = ?, updated_at = ? where id = ?")
                .param(d).param(userId).param(utc(now)).param(id).update();
    }

    // ---- reads

    /**
     * Live (or only deleted) items of one list in sort order. The flat list of a child type, without a parent, is grouped
     * by parent in the parents' order.
     */
    List<ItemDto> list(long projectId, ItemType type, Long parentId, boolean deleted) {
        String state = deleted ? "i.deleted_at is not null" : "i.deleted_at is null";
        if (parentId != null) {
            return jdbc.sql("select " + DTO_COLS + " from item i where i.project_id = ? and i.item_type = ? and i.parent_id = ? and " + state
                    + " order by i.sort_key, i.id").param(projectId).param(type.name()).param(parentId).query(this::dto).list();
        }
        if (type.kind() == ItemType.Kind.CHILD) {
            return jdbc.sql("select " + DTO_COLS + " from item i join item p on p.id = i.parent_id where i.project_id = ? and i.item_type = ? and "
                    + state + (deleted ? "" : " and p.deleted_at is null") + " order by p.sort_key, p.id, i.sort_key, i.id")
                    .param(projectId).param(type.name()).query(this::dto).list();
        }
        return jdbc.sql("select " + DTO_COLS + " from item i where i.project_id = ? and i.item_type = ? and " + state
                + " order by i.sort_key, i.id").param(projectId).param(type.name()).query(this::dto).list();
    }

    /** Live or deleted. */
    Optional<ItemDto> get(long id) {
        return jdbc.sql("select " + DTO_COLS + " from item i where i.id = ?").param(id).query(this::dto).optional();
    }

    /** Live or deleted, unlocked: for permission checks outside a batch. */
    Optional<ItemRow> findRow(long id) {
        return jdbc.sql("select " + ROW_COLS + " from item i where i.id = ?").param(id).query(this::row).optional();
    }

    List<ItemDto> byIds(Collection<Long> ids) {
        if (ids.isEmpty()) return List.of();
        return jdbc.sql("select " + DTO_COLS + " from item i where i.id = any(?)").param(longs(ids)).query(this::dto).list();
    }

    /** The live ones of {@code ids}, top-level items, in list order. */
    List<ItemDto> live(Collection<Long> ids) {
        if (ids.isEmpty()) return List.of();
        return jdbc.sql("select " + DTO_COLS + " from item i where i.id = any(?) and i.deleted_at is null order by i.sort_key, i.id")
                .param(longs(ids)).query(this::dto).list();
    }

    /** Live items of a top-level type in one 업무, in list order. */
    List<ItemDto> inBiz(long projectId, ItemType type, long bizId) {
        return jdbc.sql("select " + DTO_COLS + " from item i where i.project_id = ? and i.item_type = ? and i.biz_id = ? and i.deleted_at is null "
                + "order by i.sort_key, i.id").param(projectId).param(type.name()).param(bizId).query(this::dto).list();
    }

    /** The live children of {@code parentIds}, each parent's in list order. */
    List<ItemDto> children(Collection<Long> parentIds) {
        if (parentIds.isEmpty()) return List.of();
        return jdbc.sql("select " + DTO_COLS + " from item i where i.parent_id = any(?) and i.deleted_at is null order by i.parent_id, i.sort_key, i.id")
                .param(longs(parentIds)).query(this::dto).list();
    }

    /** The live items of the project among {@code ids} (a child's parent live too), in no particular order. */
    List<ItemRef> labels(long projectId, Collection<Long> ids) {
        if (ids.isEmpty()) return List.of();
        return jdbc.sql("select i.id, i.item_type, i.code, i.name, i.origin, i.status, coalesce(i.biz_id, p.biz_id) as biz_id from item i "
                        + "left join item p on p.id = i.parent_id "
                        + "where i.project_id = ? and i.id = any(?) and i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)")
                .param(projectId).param(longs(ids))
                .query((rs, n) -> new ItemRef(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"),
                        rs.getString("name"), rs.getString("origin"), rs.getString("status"), rs.getObject("biz_id", Long.class)))
                .list();
    }

    /**
     * {@link #labels} as the items stood at {@code at}: those made by then and not deleted then (a child by itself only),
     * each code, name and status the old value of its first change after it, else today's.
     */
    List<ItemRef> labelsAt(long projectId, Collection<Long> ids, Instant at) {
        if (ids.isEmpty()) return List.of();
        Timestamp t = Timestamp.from(at);
        return jdbc.sql("""
                select i.id, i.item_type, i.origin, coalesce(i.biz_id, p.biz_id) as biz_id,
                  case when c.found then c.v else i.code end as code, case when n.found then n.v else i.name end as name,
                  case when s.found then s.v else i.status end as status
                from item i left join item p on p.id = i.parent_id
                left join lateral (select h.old_value #>> '{}' as v, true as found from item_history h
                  where h.item_id = i.id and h.op = 'UPDATE' and h.field = 'code' and h.changed_at > ? order by h.id limit 1) c on true
                left join lateral (select h.old_value #>> '{}' as v, true as found from item_history h
                  where h.item_id = i.id and h.op = 'UPDATE' and h.field = 'name' and h.changed_at > ? order by h.id limit 1) n on true
                left join lateral (select h.old_value #>> '{}' as v, true as found from item_history h
                  where h.item_id = i.id and h.op = 'UPDATE' and h.field = 'status' and h.changed_at > ? order by h.id limit 1) s on true
                where i.project_id = ? and i.id = any(?)
                  and not exists (select 1 from item_history h where h.item_id = i.id and h.op = 'CREATE' and h.changed_at > ?)
                  and coalesce((select h.op from item_history h where h.item_id = i.id and h.op in ('DELETE', 'RESTORE') and h.changed_at <= ?
                    order by h.id desc limit 1), 'RESTORE') <> 'DELETE'""")
                .param(t).param(t).param(t).param(projectId).param(longs(ids)).param(t).param(t)
                .query((rs, n) -> new ItemRef(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"),
                        rs.getString("name"), rs.getString("origin"), rs.getString("status"), rs.getObject("biz_id", Long.class)))
                .list();
    }

    Optional<Long> projectOf(long itemId) {
        return jdbc.sql("select project_id from item where id = ?").param(itemId).query(Long.class).optional();
    }

    // ---- history

    /** Writes the rows in list order (one statement), so ids follow the order the changes were applied. */
    void insertHistory(UUID batchId, long userId, Instant at, List<HistoryRow> rows) {
        if (rows.isEmpty()) return;
        int n = rows.size();
        Long[] items = new Long[n];
        String[] ops = new String[n];
        String[] fields = new String[n];
        String[] olds = new String[n];
        String[] news = new String[n];
        String[] causes = new String[n];
        for (int i = 0; i < n; i++) {
            HistoryRow r = rows.get(i);
            items[i] = r.itemId();
            ops[i] = r.op();
            fields[i] = r.field();
            olds[i] = toJson(r.oldValue());
            news[i] = toJson(r.newValue());
            causes[i] = r.cause();
        }
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value, cause)
                select t.item_id, ?, ?, ?, t.op, t.field, t.old_value::jsonb, t.new_value::jsonb, t.cause
                from unnest(?::bigint[], ?::text[], ?::text[], ?::text[], ?::text[], ?::text[])
                  with ordinality as t(item_id, op, field, old_value, new_value, cause, ord)
                order by t.ord""")
                .param(batchId).param(userId).param(utc(at)).param(items).param(ops).param(fields).param(olds).param(news).param(causes)
                .update();
    }

    /** The newest history row of an item. */
    record LastEdit(long id, long itemId, String op, String field, long changedBy, Instant changedAt, String cause, Object oldValue) {}

    List<LastEdit> lastHistory(Collection<Long> itemIds) {
        return jdbc.sql("""
                select h.id, h.item_id, h.op, h.field, h.changed_by, h.changed_at, h.cause, h.old_value::text as old_value
                from unnest(?::bigint[]) as i(id)
                  cross join lateral (select * from item_history h where h.item_id = i.id order by h.id desc limit 1) h""")
                .param(itemIds.toArray(Long[]::new))
                .query((rs, n) -> new LastEdit(rs.getLong("id"), rs.getLong("item_id"), rs.getString("op"), rs.getString("field"),
                        rs.getLong("changed_by"), instant(rs, "changed_at"), rs.getString("cause"), fromJson(rs.getString("old_value"))))
                .list();
    }

    /** The row takes a later value of the same edit, and the batch that wrote it. */
    /** The row takes one more edit of its field: the new value, and one more version it stands for. */
    void continueHistory(long id, UUID batchId, Object newValue) {
        jdbc.sql("update item_history set new_value = ?::jsonb, batch_id = ?, edits = edits + 1 where id = ?")
                .param(toJson(newValue)).param(batchId).param(id).update();
    }

    /**
     * The row goes, its value back where it began; the versions it stood for, and this edit's, go to the item's row before
     * it that stands for versions (as {@link #lastHistoryAtOrBefore} picks them), so the rows still count every version.
     */
    void dropHistory(long id) {
        jdbc.sql("""
                with d as (delete from item_history where id = ? returning item_id, edits)
                update item_history h set edits = h.edits + d.edits + 1 from d
                where h.id = (select max(x.id) from item_history x where x.item_id = d.item_id and x.id < ? and x.op <> 'EVENT'
                  and (x.field is null or (x.field not like 'link.%' and x.field not in ('attachments', 'document'))))""")
                .param(id).param(id).update();
    }

    private HistoryEntry entry(ResultSet rs, int n) throws SQLException {
        return new HistoryEntry(rs.getLong("id"), rs.getLong("item_id"), rs.getObject("batch_id", UUID.class), rs.getLong("changed_by"),
                rs.getString("display_name"), instant(rs, "changed_at"), rs.getString("op"), rs.getString("field"),
                fromJson(rs.getString("old_value")), fromJson(rs.getString("new_value")), rs.getString("cause"), rs.getInt("edits"));
    }

    List<HistoryEntry> history(long itemId) {
        return jdbc.sql("select " + HISTORY_COLS + HISTORY_FROM + "where h.item_id = ? order by h.id").param(itemId).query(this::entry).list();
    }

    /** Rows recorded after {@code at}, newest first. */
    List<HistoryEntry> historyAfter(long itemId, Instant at) {
        return jdbc.sql("select " + HISTORY_COLS + HISTORY_FROM + "where h.item_id = ? and h.changed_at > ? order by h.id desc")
                .param(itemId).param(utc(at)).query(this::entry).list();
    }

    Optional<HistoryEntry> lastHistoryAtOrBefore(long itemId, Instant at) {
        return jdbc.sql("select " + HISTORY_COLS + HISTORY_FROM + "where h.item_id = ? and h.changed_at <= ? and h.op <> 'EVENT' "
                + "and (h.field is null or (h.field not like 'link.%' and h.field not in ('attachments', 'document'))) order by h.id desc limit 1")
                .param(itemId).param(utc(at)).query(this::entry).optional();
    }

    Optional<HistoryEntry> historyEntry(long id) {
        return jdbc.sql("select " + HISTORY_COLS + HISTORY_FROM + "where h.id = ?").param(id).query(this::entry).optional();
    }

    Optional<UUID> lastDeleteBatch(long itemId) {
        return jdbc.sql("select batch_id from item_history where item_id = ? and op = 'DELETE' order by id desc limit 1")
                .param(itemId).query(UUID.class).optional();
    }
}
