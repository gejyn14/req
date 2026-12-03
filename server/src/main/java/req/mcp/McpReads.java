package req.mcp;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import req.meta.ItemType;
import tools.jackson.databind.json.JsonMapper;

/**
 * The reads only the MCP tools make, kept small for an AI's context: one page of a list with its filters, an item's
 * place, a code's item, people's names, a document's text. Each write still goes through the services.
 */
@Component
class McpReads {

    private static final JsonMapper JSON = JsonMapper.shared();

    private final JdbcClient jdbc;

    McpReads(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** Where an item lives, live or deleted. */
    record Place(long id, long projectId, ItemType type, boolean deleted) {}

    Optional<Place> place(long itemId) {
        return jdbc.sql("select id, project_id, item_type, deleted_at is not null from item where id = ?").param(itemId)
                .query((rs, n) -> new Place(rs.getLong(1), rs.getLong(2), ItemType.valueOf(rs.getString(3)), rs.getBoolean(4))).optional();
    }

    /** The live items of the project with the code (of the type, when given). */
    List<Place> byCode(long projectId, String code, ItemType type) {
        return jdbc.sql("select id, project_id, item_type, false from item where project_id = ? and code = ? and deleted_at is null"
                        + (type == null ? "" : " and item_type = '" + type.name() + "'") + " order by id limit 20")
                .param(projectId).param(code)
                .query((rs, n) -> new Place(rs.getLong(1), rs.getLong(2), ItemType.valueOf(rs.getString(3)), rs.getBoolean(4))).list();
    }

    /**
     * Locks the item row (and its children, when {@code children}) in ascending id order, as a batch locks them, and returns
     * the item's version; empty when there is no live item. In the caller's transaction.
     */
    Optional<Long> lockVersion(long itemId, boolean children) {
        List<long[]> rows = jdbc.sql("select id, version from item where (id = ?" + (children ? " or parent_id = ?" : "") + ") and deleted_at is null"
                        + " order by id for update")
                .params(children ? List.of(itemId, itemId) : List.of(itemId))
                .query((rs, n) -> new long[] {rs.getLong(1), rs.getLong(2)}).list();
        return rows.stream().filter(r -> r[0] == itemId).map(r -> r[1]).findFirst();
    }

    Map<Long, String> names(Collection<Long> userIds) {
        Map<Long, String> out = new HashMap<>();
        if (userIds.isEmpty()) return out;
        jdbc.sql("select id, display_name from app_user where id = any(?)").param(userIds.stream().distinct().toArray(Long[]::new))
                .query(rs -> {
                    out.put(rs.getLong(1), rs.getString(2));
                });
        return out;
    }

    /** The document's markdown as last read out of the editor, else its plain text; null when it has none. */
    String document(long itemId) {
        return jdbc.sql("select coalesce(nullif(markdown, ''), text) from doc where item_id = ?").param(itemId).query(String.class).optional()
                .filter(s -> !s.isBlank()).orElse(null);
    }

    /** What list_items filters by; a null leaves it out. {@code mine}: the user is the 담당자 or made it. */
    record Filter(Long parentId, Long bizId, List<String> statuses, Long ownerId, Long mine, String origin, Long systemId, String text) {}

    record Row(long id, String code, String name, String status, Long bizId, List<Long> ownerIds, Long parentId, String parentCode, Instant updatedAt,
            Map<String, Object> fields) {}

    record Page(int total, List<Row> rows) {}

    /** One page of the live items of a list, in the list's order (a child type's by its parent first). */
    Page page(long projectId, ItemType type, Filter f, int offset, int limit, boolean withFields) {
        List<Object> params = new ArrayList<>(List.of(projectId, type.name()));
        StringBuilder where = new StringBuilder("i.project_id = ? and i.item_type = ? and i.deleted_at is null");
        boolean child = type.kind() == ItemType.Kind.CHILD;
        if (child) where.append(" and p.deleted_at is null");
        if (f.parentId() != null) {
            where.append(" and i.parent_id = ?");
            params.add(f.parentId());
        }
        if (f.bizId() != null) {
            where.append(" and i.biz_id in (with recursive t(id) as (select ?::bigint union select b.id from biz b join t on b.parent_id = t.id) select id from t)");
            params.add(f.bizId());
        }
        if (f.statuses() != null && !f.statuses().isEmpty()) {
            where.append(" and i.status = any(?)");
            params.add(f.statuses().toArray(String[]::new));
        }
        if (f.ownerId() != null) {
            where.append(" and ? = any(i.owner_ids)");
            params.add(f.ownerId());
        }
        if (f.mine() != null) {
            where.append(" and (? = any(i.owner_ids) or i.created_by = ?)");
            params.add(f.mine());
            params.add(f.mine());
        }
        if (f.origin() != null) {
            where.append(" and i.origin = ?");
            params.add(f.origin());
        }
        if (f.systemId() != null) {
            where.append(" and i.system_id = ?");
            params.add(f.systemId());
        }
        if (f.text() != null) {
            where.append(" and i.search_text like ? escape '\\'");
            params.add("%" + f.text().toLowerCase(java.util.Locale.ROOT).replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%");
        }
        params.add(limit);
        params.add(offset);
        String sql = "select i.id, i.code, i.name, i.status, i.biz_id, i.owner_ids, i.parent_id, " + (child ? "p.code" : "null") + " as parent_code, "
                + "i.updated_at, " + (withFields ? "i.fields::text" : "null") + " as fields, count(*) over () as total from item i "
                + (child ? "join item p on p.id = i.parent_id " : "") + "where " + where
                + " order by " + (child ? "p.sort_key, p.id, " : "") + "i.sort_key, i.id limit ? offset ?";
        int[] total = {0};
        List<Row> rows = jdbc.sql(sql).params(params).query((rs, n) -> {
            total[0] = rs.getInt("total");
            String fields = rs.getString("fields");
            @SuppressWarnings("unchecked")
            Map<String, Object> values = fields == null ? Map.of() : JSON.readValue(fields, Map.class);
            Timestamp at = rs.getTimestamp("updated_at");
            return new Row(rs.getLong("id"), rs.getString("code"), rs.getString("name"), rs.getString("status"), (Long) rs.getObject("biz_id", Long.class),
                    req.item.ItemRepository.longs(rs, "owner_ids"), rs.getObject("parent_id", Long.class), rs.getString("parent_code"),
                    at == null ? null : at.toInstant(), values);
        }).list();
        if (rows.isEmpty() && offset > 0) {
            total[0] = jdbc.sql("select count(*) from item i " + (child ? "join item p on p.id = i.parent_id " : "") + "where " + where)
                    .params(params.subList(0, params.size() - 2)).query(Integer.class).single();
        }
        return new Page(total[0], rows);
    }
}
