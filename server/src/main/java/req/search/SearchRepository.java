package req.search;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.link.ItemRef;
import req.meta.BizReqStatus;
import req.meta.ItemType;
import req.meta.LinkType;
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
     * One or two characters, or a query too many items match: the exact code, then the codes that start with it, then the
     * rest by code, each part asked only for what the limit still needs, so a query every item matches reads about the
     * limit's worth of items instead of every live item of the project (V12__short_search.sql). The order is the one
     * statement's before: exact code, code prefix, then code.
     */
    List<ItemRow> shortItems(long projectId, String like, String exact, String prefixLike, Set<ItemType> types, int limit) {
        return shortItems(projectId, like, exact, prefixLike, null, types, limit);
    }

    /**
     * {@code near} not null (three or more characters too many items match): the names nearest it ({@link #nearNames})
     * between the code prefix and the rest. The rest is asked for the whole limit, since the near ones are among it.
     */
    List<ItemRow> shortItems(long projectId, String like, String exact, String prefixLike, String near, Set<ItemType> types, int limit) {
        List<ItemRow> out = new ArrayList<>(rows(jdbc.sql(shortItemSql(Part.EXACT, types, limit)).param(projectId).param(like).param(exact)));
        if (out.size() < limit) {
            out.addAll(rows(jdbc.sql(shortItemSql(Part.PREFIX, types, limit - out.size())).param(projectId).param(like).param(prefixLike)
                    .param(exact)));
        }
        int coded = out.size();
        if (near != null && out.size() < limit) out.addAll(nearNames(projectId, near, like, types, limit - out.size()));
        if (out.size() < limit) {
            int rest = near == null ? limit - out.size() : limit - coded;
            out.addAll(rows(jdbc.sql(shortItemSql(Part.REST, types, rest)).param(projectId).param(like).param(prefixLike)));
        }
        return out;
    }

    /** How many of the project's names nearest a query {@link #nearNames} reads. */
    static final int NEAR_NAMES = 300;

    /**
     * A query too many items match (F1): of the {@value #NEAR_NAMES} live names of the project nearest {@code q} (V48's
     * index walked in trigram distance order), those that match, nearest first. Parameters: project, q, like pattern, q.
     */
    static String nearNamesSql(Set<ItemType> types, int limit) {
        return "with near as materialized (select i.id from item i where i.project_id = ? and i.deleted_at is null" + typeFilter(types)
                + " order by i.name <-> ? limit " + NEAR_NAMES + ") select i.id, i.item_type, i.code, i.name, i.origin, i.status, i.biz_id,"
                + " p.code as parent_code, i.fields::text as fields, i.search_text from near join item i on i.id = near.id"
                + " left join item p on p.id = i.parent_id where i.search_text ilike ? escape '\\' and " + LIVE
                + " order by i.name <-> ?, i.code limit " + limit;
    }

    List<ItemRow> nearNames(long projectId, String q, String like, Set<ItemType> types, int limit) {
        return rows(jdbc.sql(nearNamesSql(types, limit)).param(projectId).param(q).param(like).param(q));
    }

    /** The live items of the types whose lower-cased code is one of {@code codes}, by code (item_project_lower_code). */
    List<ItemRow> byCodes(long projectId, List<String> codes, Set<ItemType> types) {
        if (codes.isEmpty()) return List.of();
        return rows(jdbc.sql("select i.id, i.item_type, i.code, i.name, i.origin, i.status, i.biz_id, p.code as parent_code, i.fields::text as fields,"
                        + " i.search_text from item i left join item p on p.id = i.parent_id where i.project_id = ? and lower(i.code) = any(?) and "
                        + LIVE + typeFilter(types) + " order by i.code")
                .param(projectId).param(codes.toArray(String[]::new)));
    }

    /** Whether more than {@code n} live items of the types match; it reads at most {@code n + 1} of them. */
    boolean matchesMoreThan(long projectId, String like, Set<ItemType> types, int n) {
        return jdbc.sql("select count(*) from (select 1 from item i left join item p on p.id = i.parent_id where i.project_id = ?"
                        + " and i.search_text ilike ? escape '\\' and " + LIVE + typeFilter(types) + " limit " + (n + 1) + ") m")
                .param(projectId).param(like).query(Long.class).single() > n;
    }

    /** How many of the nearest names {@link #similarSql} scores. */
    static final int NEAREST_NAMES = 50;

    /**
     * The live items of the types closest to a text being written, best first. With a name: of the
     * {@value #NEAREST_NAMES} items whose names are nearest it (for requirements, the V26 index walked in trigram distance
     * order), the mean of the name's similarity to the item's name and of the text's to the item's search text. Without
     * one: the text's similarity, over every live item of the types. Another person's 작성중 is no one's requirement yet: it
     * is left out. Positional parameters: the text when not {@code named}, then the project, the item excluded, the viewer,
     * then with {@code named} the name twice and the text.
     */
    static String similarSql(Set<ItemType> types, boolean named, int limit) {
        String live = "from item i left join item p on p.id = i.parent_id where i.project_id = ? and " + LIVE + typeFilter(types)
                + " and i.id <> ? and (i.status is distinct from '" + BizReqStatus.DRAFT.label() + "' or i.created_by = ?)";
        String columns = "select i.id, i.item_type, i.code, i.name, i.status, i.biz_id, ";
        if (!named) return columns + "similarity(i.search_text, ?) as score " + live + " order by score desc, i.id desc limit " + limit;
        return "with near as materialized (select i.id " + live + " order by i.name <-> ? limit " + NEAREST_NAMES + ") " + columns
                + "(similarity(coalesce(i.name, ''), ?) + similarity(i.search_text, ?)) / 2 as score from near join item i on i.id = near.id"
                + " order by score desc, i.id desc limit " + limit;
    }

    List<SimilarItem> similar(long projectId, Set<ItemType> types, String name, String text, long exclude, long viewer, int limit) {
        var spec = jdbc.sql(similarSql(types, !name.isEmpty(), limit));
        spec = name.isEmpty() ? spec.param(text).param(projectId).param(exclude).param(viewer)
                : spec.param(projectId).param(exclude).param(viewer).param(name).param(name).param(text);
        return spec.query((rs, n) -> {
            long biz = rs.getLong("biz_id");
            return new SimilarItem(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"),
                    rs.getString("status"), rs.wasNull() ? null : biz, rs.getDouble("score"));
        }).list();
    }

    /** The item 연결 추가 suggests for: its 업무 (a child's, its parent's), its name and the plain text of its content or description. */
    record Subject(long id, long projectId, ItemType type, Long bizId, String name, String text) {}

    /** A rich text value's text, or a plain text value; null for anything else. */
    private static String plain(String field) {
        return "case jsonb_typeof(i.fields->'%1$s') when 'object' then i.fields->'%1$s'->>'text' when 'string' then i.fields->>'%1$s' end"
                .formatted(field);
    }

    Optional<Subject> subject(long itemId) {
        return jdbc.sql("select i.id, i.project_id, i.item_type, coalesce(i.biz_id, p.biz_id) as biz_id, coalesce(i.name, '') as name, coalesce("
                        + plain("content") + ", " + plain("description") + ", '') as text from item i left join item p on p.id = i.parent_id "
                        + "where i.id = ? and " + LIVE)
                .param(itemId)
                .query((rs, n) -> new Subject(rs.getLong("id"), rs.getLong("project_id"), ItemType.valueOf(rs.getString("item_type")),
                        rs.getObject("biz_id", Long.class), rs.getString("name"), rs.getString("text")))
                .optional();
    }

    long incoming(LinkType type, long toId) {
        return jdbc.sql("select count(*) from link where link_type = ? and to_id = ?").param(type.name()).param(toId).query(Long.class).single();
    }

    /** An item with more links than this is a hub (공통코드 and the like): it says nothing about which items belong together. */
    static final int HUB = 100;
    /** At most this many of the items linked to a neighbour are scored, those linked through the most neighbours first. */
    static final int NEIGHBOURS_SCORED = 200;

    /**
     * The live items of type {@code other} in the item's project that the link could join, not the item itself nor one it
     * already has this link with (either way for a lateral type; for a type with a cardinality, not one that is full):
     * with {@code keyed}, the {@value #NEAREST_NAMES} whose names are nearest {@code :key}; and those linked to one of the
     * item's neighbours (the live items it links to, either way), up to {@value #NEIGHBOURS_SCORED}. A hub neighbour
     * counts for nothing, and a hub item has no neighbours worth asking; and those a body mentions with the item at its
     * other end ({@code item_mention}, either way), up to {@value #MENTIONS_SCORED}, marked {@code mentioned}. Each is
     * scored as V1 scores a requirement being written ({@link #similarSql}). Named parameters: {@code x}, {@code p},
     * {@code key}, {@code name}, {@code whole}.
     */
    static String linkCandidatesSql(LinkType type, boolean out, ItemType other, boolean keyed) {
        String t = type.name();
        String linked = type.lateral()
                ? "(e.from_id = :x and e.to_id = i.id or e.from_id = i.id and e.to_id = :x)"
                : out ? "e.from_id = :x and e.to_id = i.id" : "e.from_id = i.id and e.to_id = :x";
        String room = out && type.maxIncomingPerTarget() != null
                ? " and (select count(*) from link f where f.link_type = '" + t + "' and f.to_id = i.id) < " + type.maxIncomingPerTarget() : "";
        String eligible = "i.project_id = :p and i.item_type = '" + other.name() + "' and " + LIVE + " and i.id <> :x and not exists (select 1 "
                + "from link e where e.link_type = '" + t + "' and " + linked + ")" + room;
        String from = " from item i left join item p on p.id = i.parent_id where ";
        String near = keyed ? "near as materialized (select i.id" + from + eligible + " order by i.name <-> :key limit " + NEAREST_NAMES + "), "
                : "near as (select null::bigint as id where false), ";
        return "with " + near
                + "ends as materialized (select distinct case when l.from_id = :x then l.to_id else l.from_id end as id from link l "
                + "where l.from_id = :x or l.to_id = :x limit " + (HUB + 1) + "), "
                + "nb as materialized (select n.id from ends n join item i on i.id = n.id left join item p on p.id = i.parent_id where "
                + "(select count(*) from ends) <= " + HUB + " and " + LIVE + " and (select count(*) from (select 1 from link d where d.from_id = n.id "
                + "union all select 1 from link d where d.to_id = n.id limit " + (HUB + 1) + ") d) <= " + HUB + "), "
                + "via as materialized (select i.id, count(distinct c.n)::int as via from (select l.to_id as id, l.from_id as n from link l "
                + "join nb on nb.id = l.from_id union all select l.from_id, l.to_id from link l join nb on nb.id = l.to_id) c join item i on i.id = c.id "
                + "left join item p on p.id = i.parent_id where " + eligible + " group by i.id order by via desc, i.id desc limit " + NEIGHBOURS_SCORED
                + "), ment as materialized (select distinct i.id from (select m.target_id as id from item_mention m where m.source_id = :x "
                + "union select m.source_id from item_mention m where m.target_id = :x) c join item i on i.id = c.id "
                + "left join item p on p.id = i.parent_id where " + eligible + " order by i.id desc limit " + MENTIONS_SCORED
                + ") select i.id, i.item_type, i.code, i.name, i.origin, i.status, coalesce(i.biz_id, p.biz_id) as biz_id, "
                + "(similarity(coalesce(i.name, ''), :name) + similarity(i.search_text, :whole)) / 2 as text, coalesce(v.via, 0) as via, "
                + "mt.id is not null as mentioned "
                + "from (select id from near union select id from via union select id from ment) pool join item i on i.id = pool.id "
                + "left join item p on p.id = i.parent_id left join via v on v.id = i.id left join ment mt on mt.id = i.id";
    }

    /** At most this many of the items a body of the item mentions, or whose body mentions it, are scored, the newest first. */
    static final int MENTIONS_SCORED = 50;

    /** {@code key} blank: no text to look names up by, so only the items the neighbours link. */
    List<LinkRanking.Candidate> linkCandidates(Subject x, LinkType type, boolean out, ItemType other, String key, String name, String whole) {
        return jdbc.sql(linkCandidatesSql(type, out, other, !key.isBlank())).param("x", x.id()).param("p", x.projectId()).param("key", key)
                .param("name", name).param("whole", whole)
                .query((rs, n) -> {
                    ItemRef ref = ref(rs);
                    return new LinkRanking.Candidate(ref, rs.getDouble("text"), x.bizId() != null && Objects.equals(ref.bizId(), x.bizId()),
                            rs.getInt("via"), rs.getBoolean("mentioned"));
                })
                .list();
    }

    private List<ItemRow> rows(JdbcClient.StatementSpec spec) {
        return spec.query((rs, n) -> new ItemRow(ref(rs), rs.getString("parent_code"), rs.getString("name"), rs.getString("fields"),
                        rs.getString("search_text")))
                .list();
    }

    /**
     * Parameters in order: project, like pattern (over the mention-free, lower-cased {@code search_body}). One statement
     * for every length. A comment carries its project (V13): text few comments hold comes from the trigram index, and text
     * most hold (one or two characters, or a common longer word) from the project's live comments newest first
     * ({@code comment_project}), read until the limit, like the short item search.
     */
    static String commentSql(Set<ItemType> types, int limit) {
        return """
                select c.id as comment_id, c.thread_id, c.body, i.id, i.item_type, i.code, i.name, i.origin, i.status, i.biz_id, p.code as parent_code
                from comment c join comment_thread t on t.id = c.thread_id
                join item i on i.id = t.item_id left join item p on p.id = i.parent_id
                where c.project_id = ? and c.deleted_at is null and c.search_body ilike ? escape '\\' and\s""" + LIVE + typeFilter(types) + """
                 order by c.id desc limit\s""" + limit;
    }

    List<CommentRow> comments(long projectId, String like, Set<ItemType> types, int limit) {
        return jdbc.sql(commentSql(types, limit)).param(projectId).param(like)
                .query((rs, n) -> new CommentRow(rs.getLong("comment_id"), rs.getLong("thread_id"), ref(rs), rs.getString("parent_code"),
                        rs.getString("body")))
                .list();
    }

    private static ItemRef ref(ResultSet rs) throws SQLException {
        long biz = rs.getLong("biz_id");
        return new ItemRef(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"),
                rs.getString("origin"), rs.getString("status"), rs.wasNull() ? null : biz);
    }

    /** The text values of an item's fields, in stored order (strings, the strings of lists, a rich text value's text). */
    List<String> fieldTexts(String fieldsJson) {
        List<String> out = new ArrayList<>();
        JsonNode root = json.readTree(fieldsJson);
        for (Map.Entry<String, JsonNode> e : root.properties()) {
            JsonNode v = e.getValue();
            if (v.isString()) out.add(v.asString());
            else if (v.isObject() && v.path("text").isString()) out.add(v.path("text").asString());
            else if (v.isArray()) for (Iterator<JsonNode> it = v.iterator(); it.hasNext();) {
                JsonNode x = it.next();
                if (x.isString()) out.add(x.asString());
            }
        }
        return out;
    }
}
