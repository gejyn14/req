package req.search;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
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

    private final JdbcClient jdbc;
    private final JsonMapper json;

    SearchRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    private static String typeFilter(Set<ItemType> types) {
        if (types.isEmpty()) return "";
        // enum names only: nothing user-typed reaches the SQL text
        return " and i.item_type in (" + types.stream().map(t -> "'" + t.name() + "'").sorted().collect(Collectors.joining(",")) + ")";
    }

    /**
     * Until the transaction ends, every statement is planned for its parameter values. After five runs of a statement on
     * a connection the driver prepares it on the server, and PostgreSQL may then keep one plan for any value: that plan
     * cannot use the trigram indexes, whose use depends on the text (a 3-character query: 28 ms instead of 0.7), and a
     * short query sorts every match in full (112 ms instead of 55).
     */
    void planForTheseValues() {
        jdbc.sql("set local plan_cache_mode = force_custom_plan").update();
    }

    /** Parameters in order: project, like pattern, exact code, code prefix pattern, q (for similarity). */
    static String itemSql(Set<ItemType> types, int limit) {
        return itemSql(types, limit, "similarity(i.search_text, ?) desc, ");
    }

    /** One part of a short query's order: the exact code, codes that start with it, the rest. */
    enum Part {
        EXACT("lower(i.code) = ?"),
        PREFIX("lower(i.code) like ? escape '\\' and lower(i.code) <> ?"),
        REST("not (lower(i.code) like ? escape '\\')");

        final String sql;

        Part(String sql) {
            this.sql = sql;
        }
    }

    /**
     * For one or two characters, which match most items and no trigram index can find: one part of the order, by code
     * alone (similarity would be worked out for every match). Parameters in order: project, like pattern, then the exact
     * code ({@code EXACT}), the code prefix pattern and the exact code ({@code PREFIX}), or the code prefix pattern
     * ({@code REST}).
     */
    static String shortItemSql(Part part, Set<ItemType> types, int limit) {
        return "select i.id, i.item_type, i.code, i.name, i.origin, i.status, i.biz_id, p.code as parent_code, i.fields::text as fields,"
                + " i.search_text from item i left join item p on p.id = i.parent_id where i.project_id = ? and i.search_text ilike ?"
                + " escape '\\' and " + LIVE + typeFilter(types) + " and " + part.sql + " order by i.code limit " + limit;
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

    /** Three or more characters: closeness to q after the code matches. */
    List<ItemRow> items(long projectId, String like, String exact, String prefixLike, String q, Set<ItemType> types, int limit) {
        return rows(jdbc.sql(itemSql(types, limit)).param(projectId).param(like).param(exact).param(prefixLike).param(q));
    }

    /**
     * One or two characters: the exact code, then the codes that start with it, then the rest by code, each part asked
     * only for what the limit still needs, so a query every item matches reads about the limit's worth of items instead of
     * every live item of the project (V12__short_search.sql). The order is the one statement's before: exact code, code
     * prefix, then code.
     */
    List<ItemRow> shortItems(long projectId, String like, String exact, String prefixLike, Set<ItemType> types, int limit) {
        List<ItemRow> out = new ArrayList<>(rows(jdbc.sql(shortItemSql(Part.EXACT, types, limit)).param(projectId).param(like).param(exact)));
        if (out.size() < limit) {
            out.addAll(rows(jdbc.sql(shortItemSql(Part.PREFIX, types, limit - out.size())).param(projectId).param(like).param(prefixLike)
                    .param(exact)));
        }
        if (out.size() < limit) {
            out.addAll(rows(jdbc.sql(shortItemSql(Part.REST, types, limit - out.size())).param(projectId).param(like).param(prefixLike)));
        }
        return out;
    }

    private List<ItemRow> rows(JdbcClient.StatementSpec spec) {
        return spec.query((rs, n) -> new ItemRow(ref(rs), rs.getString("parent_code"), rs.getString("name"), rs.getString("fields"),
                        rs.getString("search_text")))
                .list();
    }

    /**
     * Three or more characters, from the trigram index. Parameters in order: project, like pattern (over the
     * mention-free, lower-cased {@code search_body}). The project is the thread's: on the comment's own, the planner
     * walks the project's comments newest first whenever it overestimates the text, and ANALYZE's sample can make it
     * overestimate rare text (SearchServiceTest.commentSearchCanUseTheTrigramIndex).
     */
    static String commentSql(Set<ItemType> types, int limit) {
        return commentSql(types, limit, "t.project_id");
    }

    /**
     * One or two characters, which most comments hold and no trigram index can find: the same by the comment's own
     * project (V13), so the project's live comments are read newest first ({@code comment_project}) until the limit, as
     * the short item search walks codes. Parameters as {@link #commentSql}.
     */
    static String shortCommentSql(Set<ItemType> types, int limit) {
        return commentSql(types, limit, "c.project_id");
    }

    private static String commentSql(Set<ItemType> types, int limit, String project) {
        return """
                select c.id as comment_id, c.thread_id, c.body, i.id, i.item_type, i.code, i.name, i.origin, i.status, i.biz_id, p.code as parent_code
                from comment c join comment_thread t on t.id = c.thread_id
                join item i on i.id = t.item_id left join item p on p.id = i.parent_id
                where %s = ? and c.deleted_at is null and c.search_body ilike ? escape '\\' and\s""".formatted(project) + LIVE + typeFilter(types) + """
                 order by c.id desc limit\s""" + limit;
    }

    /** Three or more characters ({@link #commentSql}). */
    List<CommentRow> comments(long projectId, String like, Set<ItemType> types, int limit) {
        return commentRows(jdbc.sql(commentSql(types, limit)).param(projectId).param(like));
    }

    /** One or two characters ({@link #shortCommentSql}). */
    List<CommentRow> shortComments(long projectId, String like, Set<ItemType> types, int limit) {
        return commentRows(jdbc.sql(shortCommentSql(types, limit)).param(projectId).param(like));
    }

    private List<CommentRow> commentRows(JdbcClient.StatementSpec spec) {
        return spec.query((rs, n) -> new CommentRow(rs.getLong("comment_id"), rs.getLong("thread_id"), ref(rs), rs.getString("parent_code"),
                        rs.getString("body")))
                .list();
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
