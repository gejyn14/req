package req.search;

import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.postgresql.PGStatement;
import org.springframework.jdbc.core.ArgumentPreparedStatementSetter;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;
import req.link.ItemRef;
import req.meta.ItemType;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** The two searches. {@code like} parameters are already escaped patterns; {@code q} is the trimmed, lower-cased text. */
@Repository
class SearchRepository {

    /** A live item: not deleted, and for a child neither is its parent. */
    private static final String LIVE = "i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)";

    record ItemRow(ItemRef item, String parentCode, String name, String fieldsJson, String searchText) {}

    record CommentRow(long id, long threadId, ItemRef item, String parentCode, String body) {}

    private final JdbcTemplate template;
    private final JsonMapper json;

    SearchRepository(JdbcTemplate template, JsonMapper json) {
        this.template = template;
        this.json = json;
    }

    private static String typeFilter(Set<ItemType> types) {
        if (types.isEmpty()) return "";
        // enum names only: nothing user-typed reaches the SQL text
        return " and i.item_type in (" + types.stream().map(t -> "'" + t.name() + "'").sorted().collect(Collectors.joining(",")) + ")";
    }

    /**
     * Runs a search planned for its own values every time. After five runs of a statement on a connection the driver
     * would prepare it on the server, and PostgreSQL may then keep one plan for any value: that plan cannot use the
     * trigram indexes, whose use depends on the text (a 3-character query: 28 ms instead of 0.7), and a short query
     * sorts every match in full (112 ms instead of 55). Never prepared on the server, each run is planned at bind time
     * with its values, at no extra round trip.
     */
    private <T> List<T> query(String sql, RowMapper<T> rows, Object... params) {
        return template.query(con -> {
            PreparedStatement ps = con.prepareStatement(sql);
            ps.unwrap(PGStatement.class).setPrepareThreshold(0);
            new ArgumentPreparedStatementSetter(params).setValues(ps);
            return ps;
        }, rows);
    }

    /** Parameters in order: project, like pattern, exact code, code prefix pattern, q (for similarity). */
    static String itemSql(Set<ItemType> types, int limit) {
        return itemSql(types, limit, "similarity(i.search_text, ?) desc, ");
    }

    /**
     * For one or two characters, which match most items: the same without similarity, which would be worked out for every
     * match before the limit. Parameters in order: project, like pattern, exact code, code prefix pattern.
     */
    static String shortItemSql(Set<ItemType> types, int limit) {
        return itemSql(types, limit, "");
    }

    private static String itemSql(Set<ItemType> types, int limit, String closeness) {
        return """
                select i.id, i.item_type, i.code, i.name, i.origin, i.status, i.biz_id, p.code as parent_code, i.fields::text as fields, i.search_text
                from item i left join item p on p.id = i.parent_id
                where i.project_id = ? and i.search_text ilike ? escape '\\' and\s""" + LIVE + typeFilter(types) + """
                 order by (lower(i.code) = ?) desc, (lower(i.code) like ? escape '\\') desc,\s""" + closeness + """
                i.code
                limit\s""" + limit;
    }

    /** {@code q == null}: order by code alone ({@link #shortItemSql}); otherwise closeness to q after the code matches. */
    List<ItemRow> items(long projectId, String like, String exact, String prefixLike, String q, Set<ItemType> types, int limit) {
        RowMapper<ItemRow> row = (rs, n) -> new ItemRow(ref(rs), rs.getString("parent_code"), rs.getString("name"), rs.getString("fields"),
                rs.getString("search_text"));
        return q == null ? query(shortItemSql(types, limit), row, projectId, like, exact, prefixLike)
                : query(itemSql(types, limit), row, projectId, like, exact, prefixLike, q);
    }

    /** Parameters in order: project, like pattern (over the mention-free, lower-cased {@code search_body}). */
    static String commentSql(Set<ItemType> types, int limit) {
        return """
                select c.id as comment_id, c.thread_id, c.body, i.id, i.item_type, i.code, i.name, i.origin, i.status, i.biz_id, p.code as parent_code
                from comment c join comment_thread t on t.id = c.thread_id
                join item i on i.id = t.item_id left join item p on p.id = i.parent_id
                where t.project_id = ? and c.deleted_at is null and c.search_body ilike ? escape '\\' and\s""" + LIVE + typeFilter(types) + """
                 order by c.id desc limit\s""" + limit;
    }

    List<CommentRow> comments(long projectId, String like, Set<ItemType> types, int limit) {
        return query(commentSql(types, limit), (rs, n) -> new CommentRow(rs.getLong("comment_id"), rs.getLong("thread_id"), ref(rs),
                rs.getString("parent_code"), rs.getString("body")), projectId, like);
    }

    private static ItemRef ref(ResultSet rs) throws SQLException {
        long biz = rs.getLong("biz_id");
        return new ItemRef(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"),
                rs.getString("origin"), rs.getString("status"), rs.wasNull() ? null : biz);
    }

    /** The text values of an item's fields, in stored order (strings, and the strings of lists). */
    List<String> fieldTexts(String fieldsJson) {
        List<String> out = new ArrayList<>();
        JsonNode root = json.readTree(fieldsJson);
        for (Map.Entry<String, JsonNode> e : root.properties()) {
            JsonNode v = e.getValue();
            if (v.isString()) out.add(v.asString());
            else if (v.isArray()) for (Iterator<JsonNode> it = v.iterator(); it.hasNext();) {
                JsonNode x = it.next();
                if (x.isString()) out.add(x.asString());
            }
        }
        return out;
    }
}
