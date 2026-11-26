package req.comment;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Types;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.SqlParameterValue;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.attachment.AttachmentRepository;
import req.attachment.AttachmentView;
import req.item.ItemLabel;
import req.meta.ItemType;

/**
 * SQL for comment_thread and comment. A thread counts, and is shown, only while it has a comment not deleted and its item
 * is live (a child's parent too); those rules are in the queries below and nowhere else.
 */
@Repository
class CommentRepository {

    /** An item as comments need it. {@code live}: not deleted, and for a child neither is its parent. */
    record ItemInfo(long id, long projectId, ItemType type, Long parentId, Long bizId, String code, String name, boolean live) {
        ItemLabel label() {
            return new ItemLabel(id, type, code, name);
        }
    }

    record ThreadRow(long id, long projectId, long itemId, String field, RangeAnchor anchor, Instant resolvedAt, Long resolvedBy,
            long createdBy, Instant createdAt) {}

    record CommentRow(long id, long threadId, long authorId, Instant deletedAt, List<Long> mentions) {}

    /** What the list panel asks for; {@code resolved} null for both states, {@code mentioned} null for anyone. */
    record ListQuery(long projectId, ItemType type, Long parentId, Boolean resolved, Long mentioned, int limit) {}

    /** The counts' address of thread {@code t}: its field, {@code _row} for a row thread, {@code _doc} for a document range. */
    private static final String ADDR = "coalesce(t.field, case when t.anchor is null then '_row' else '_doc' end) as addr";

    /** A live comment of thread {@code t}. */
    private static final String HAS_LIVE = "exists (select 1 from comment c where c.thread_id = t.id and c.deleted_at is null)";

    /**
     * The open threads of one list (project, type) by item and field, in one grouped query: the list's open threads come
     * from the partial index comment_thread_open by project and type (a thread carries its item's, V13), each item by its
     * key, and each thread's live comment by one probe of comment_by_thread; no other project's rows are read and neither
     * comment table is scanned (CommentServiceTest.openCountsUsesThePartialIndex, CommentScopeTest). Parameters:
     * project, type. {@code addr} is {@link #ADDR}. {@link #OPEN_COUNTS_IN_PARENT_SQL} narrows it to the children of one parent.
     */
    static final String OPEN_COUNTS_SQL = "select t.item_id, " + ADDR + ", count(*) as n\n" + """
            from item i
            join comment_thread t on t.item_id = i.id and t.resolved_at is null
            left join item p on p.id = i.parent_id
            where i.project_id = ? and i.item_type = ? and i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)
              and t.project_id = i.project_id and t.item_type = i.item_type and\s""" + HAS_LIVE + """

            group by t.item_id, addr""";

    /** The children of one parent only: one more parameter, the parent. */
    private static final String OPEN_COUNTS_IN_PARENT_SQL = OPEN_COUNTS_SQL.substring(0, OPEN_COUNTS_SQL.lastIndexOf("group by"))
            + "and i.parent_id = ?\n" + OPEN_COUNTS_SQL.substring(OPEN_COUNTS_SQL.lastIndexOf("group by"));

    private static final String THREAD_COLS = "t.id, t.project_id, t.item_id, t.field, t.anchor->>'kind' as anchor_kind, "
            + "t.anchor->>'start' as anchor_start, t.anchor->>'end' as anchor_end, t.anchor->>'quote' as anchor_quote, "
            + "t.resolved_at, t.resolved_by, t.created_by, t.created_at";
    private static final String COMMENT_COLS = "c.id, c.thread_id, c.author_id, c.body, c.mentions, c.created_at, c.edited_at, c.deleted_at";
    /** Latest comment or edit of the thread's live comments, or its resolve. */
    private static final String LAST_ACTIVITY = """
            greatest((select max(coalesce(c.edited_at, c.created_at)) from comment c where c.thread_id = t.id and c.deleted_at is null),
              t.resolved_at) as last_at""";

    private final JdbcClient jdbc;
    private final AttachmentRepository attachments;

    CommentRepository(JdbcClient jdbc, AttachmentRepository attachments) {
        this.jdbc = jdbc;
        this.attachments = attachments;
    }

    private static OffsetDateTime utc(Instant t) {
        return t.atOffset(ZoneOffset.UTC);
    }

    private static Instant instant(ResultSet rs, String col) throws SQLException {
        OffsetDateTime t = rs.getObject(col, OffsetDateTime.class);
        return t == null ? null : t.toInstant();
    }

    // ---- items and locks

    Optional<ItemInfo> item(long itemId) {
        return jdbc.sql("""
                select i.id, i.project_id, i.item_type, i.parent_id, i.biz_id, i.code, i.name,
                  (i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)) as live
                from item i left join item p on p.id = i.parent_id where i.id = ?""")
                .param(itemId)
                .query((rs, n) -> new ItemInfo(rs.getLong("id"), rs.getLong("project_id"), ItemType.valueOf(rs.getString("item_type")),
                        rs.getObject("parent_id", Long.class), rs.getObject("biz_id", Long.class), rs.getString("code"), rs.getString("name"),
                        rs.getBoolean("live")))
                .optional();
    }

    /**
     * Serializes the comment changes of one item until the transaction ends, so the counts each change reads (and pushes)
     * follow the commit order.
     */
    void lockItem(long itemId) {
        jdbc.sql("select pg_advisory_xact_lock(hashtextextended(?, 0))").param("comments:" + itemId).query((rs, n) -> 1).list();
    }

    // ---- threads

    private ThreadRow threadRow(ResultSet rs, int n) throws SQLException {
        String kind = rs.getString("anchor_kind");
        RangeAnchor anchor = kind == null ? null
                : new RangeAnchor(kind, rs.getString("anchor_start"), rs.getString("anchor_end"), rs.getString("anchor_quote"));
        return new ThreadRow(rs.getLong("id"), rs.getLong("project_id"), rs.getLong("item_id"), rs.getString("field"), anchor,
                instant(rs, "resolved_at"), rs.getObject("resolved_by", Long.class), rs.getLong("created_by"), instant(rs, "created_at"));
    }

    Optional<ThreadRow> thread(long threadId) {
        return jdbc.sql("select " + THREAD_COLS + " from comment_thread t where t.id = ?").param(threadId).query(this::threadRow).optional();
    }

    /** {@code field} or {@code anchor}, never both; neither for a row thread. */
    long insertThread(long projectId, long itemId, String field, RangeAnchor anchor, long userId, Instant now) {
        return jdbc.sql("""
                insert into comment_thread (project_id, item_id, field, anchor, created_by, created_at)
                values (?, ?, ?, case when ?::text is not null
                  then jsonb_build_object('kind', ?::text, 'start', ?::text, 'end', ?::text, 'quote', ?::text) end, ?, ?)
                returning id""")
                .param(projectId).param(itemId).param(text(field))
                .param(text(anchor == null ? null : anchor.kind())).param(text(anchor == null ? null : anchor.kind()))
                .param(text(anchor == null ? null : anchor.start())).param(text(anchor == null ? null : anchor.end()))
                .param(text(anchor == null ? null : anchor.quote()))
                .param(userId).param(utc(now))
                .query(Long.class).single();
    }

    private static SqlParameterValue text(String s) {
        return new SqlParameterValue(Types.VARCHAR, s);
    }

    /** The range thread's new place; its kind and quote stay. */
    void setAnchor(long threadId, RangeAnchor anchor) {
        jdbc.sql("update comment_thread set anchor = anchor || jsonb_build_object('start', ?::text, 'end', ?::text) where id = ? and anchor is not null")
                .param(anchor.start()).param(anchor.end()).param(threadId).update();
    }

    void setResolved(long threadId, Instant at, Long by) {
        Object when = at == null ? new SqlParameterValue(Types.TIMESTAMP_WITH_TIMEZONE, null) : utc(at);
        jdbc.sql("update comment_thread set resolved_at = ?, resolved_by = ? where id = ?")
                .param(when).param(new SqlParameterValue(Types.BIGINT, by)).param(threadId).update();
    }

    boolean hasLiveComment(long threadId) {
        return jdbc.sql("select exists (select 1 from comment c where c.thread_id = ? and c.deleted_at is null)").param(threadId)
                .query(Boolean.class).single();
    }

    // ---- comments

    long insertComment(long threadId, long authorId, String body, List<Long> mentions, Instant now) {
        return jdbc.sql("insert into comment (thread_id, author_id, body, mentions, created_at) values (?, ?, ?, ?, ?) returning id")
                .param(threadId).param(authorId).param(body).param(mentions.toArray(Long[]::new)).param(utc(now)).query(Long.class).single();
    }

    /** Locked, so an edit and a delete of the same comment cannot interleave. */
    Optional<CommentRow> lockComment(long commentId) {
        return jdbc.sql("select id, thread_id, author_id, deleted_at, mentions from comment where id = ? for update").param(commentId)
                .query((rs, n) -> new CommentRow(rs.getLong("id"), rs.getLong("thread_id"), rs.getLong("author_id"), instant(rs, "deleted_at"),
                        Arrays.asList((Long[]) rs.getArray("mentions").getArray())))
                .optional();
    }

    void updateBody(long commentId, String body, List<Long> mentions, Instant now) {
        jdbc.sql("update comment set body = ?, mentions = ?, edited_at = ? where id = ?")
                .param(body).param(mentions.toArray(Long[]::new)).param(utc(now)).param(commentId).update();
    }

    void softDelete(long commentId, Instant now) {
        jdbc.sql("update comment set deleted_at = ? where id = ?").param(utc(now)).param(commentId).update();
    }

    private CommentView comment(ResultSet rs, int n) throws SQLException {
        boolean deleted = rs.getObject("deleted_at") != null;
        List<Long> mentions = deleted ? List.of() : Arrays.asList((Long[]) rs.getArray("mentions").getArray());
        return new CommentView(rs.getLong("id"), rs.getLong("thread_id"), rs.getLong("author_id"), deleted ? null : rs.getString("body"),
                List.copyOf(mentions), instant(rs, "created_at"), instant(rs, "edited_at"), deleted, List.of());
    }

    /** The comments with their live attachments (one query for all of them); deleted comments show none. */
    private List<CommentView> withAttachments(List<CommentView> cs) {
        List<Long> live = cs.stream().filter(c -> !c.deleted()).map(CommentView::id).toList();
        Map<Long, List<AttachmentView>> files = attachments.liveForComments(live);
        if (files.isEmpty()) return cs;
        return cs.stream().map(c -> files.containsKey(c.id()) ? c.withAttachments(files.get(c.id())) : c).toList();
    }

    Optional<CommentView> commentView(long commentId) {
        return withAttachments(jdbc.sql("select " + COMMENT_COLS + " from comment c where c.id = ?").param(commentId).query(this::comment).list())
                .stream().findFirst();
    }

    /** Every comment of the threads, deleted ones too, by thread in id order. */
    Map<Long, List<CommentView>> comments(Collection<Long> threadIds) {
        Map<Long, List<CommentView>> out = new HashMap<>();
        if (threadIds.isEmpty()) return out;
        for (CommentView c : withAttachments(jdbc.sql("select " + COMMENT_COLS + " from comment c where c.thread_id = any(?) order by c.thread_id, c.id")
                .param(threadIds.toArray(Long[]::new)).query(this::comment).list())) {
            out.computeIfAbsent(c.threadId(), k -> new ArrayList<>()).add(c);
        }
        return out;
    }

    // ---- views

    private record Head(ThreadRow t, ItemLabel item, Instant lastAt) {}

    private Head head(ResultSet rs, int n) throws SQLException {
        return new Head(threadRow(rs, n), new ItemLabel(rs.getLong("item_id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"),
                rs.getString("name")), instant(rs, "last_at"));
    }

    private List<ThreadView> views(List<Head> heads) {
        Map<Long, List<CommentView>> byThread = comments(heads.stream().map(h -> h.t().id()).toList());
        return heads.stream().map(h -> new ThreadView(h.t().id(), h.item(), h.t().field(), h.t().anchor(), h.t().resolvedAt(), h.t().resolvedBy(),
                h.t().createdBy(), h.t().createdAt(), h.lastAt(), byThread.getOrDefault(h.t().id(), List.of()))).toList();
    }

    private static final String HEAD_FROM = " from comment_thread t join item i on i.id = t.item_id ";

    /** The thread whatever its state (an emptied one too), for the answer to a change. */
    Optional<ThreadView> view(long threadId) {
        List<Head> h = jdbc.sql("select " + THREAD_COLS + ", i.item_type, i.code, i.name, " + LAST_ACTIVITY + HEAD_FROM + "where t.id = ?")
                .param(threadId).query(this::head).list();
        return views(h).stream().findFirst();
    }

    /** The item's threads with a live comment, open or resolved, oldest first (deleted items too: their own page). */
    List<ThreadView> forItem(long itemId) {
        return views(jdbc.sql("select " + THREAD_COLS + ", i.item_type, i.code, i.name, " + LAST_ACTIVITY + HEAD_FROM
                + "where t.item_id = ? and " + HAS_LIVE + " order by t.id").param(itemId).query(this::head).list());
    }

    /** The list panel: threads of live items with a live comment, newest activity first. */
    List<ThreadView> forList(ListQuery q) {
        var sql = new StringBuilder("select * from (select " + THREAD_COLS + ", i.item_type, i.code, i.name, " + LAST_ACTIVITY + HEAD_FROM
                + "left join item p on p.id = i.parent_id where t.project_id = :p and i.project_id = :p and i.item_type = :type "
                + "and i.deleted_at is null and (i.parent_id is null or p.deleted_at is null) and " + HAS_LIVE);
        var params = new LinkedHashMap<String, Object>();
        params.put("p", q.projectId());
        params.put("type", q.type().name());
        if (q.parentId() != null) {
            sql.append(" and i.parent_id = :parent");
            params.put("parent", q.parentId());
        }
        if (q.resolved() != null) sql.append(q.resolved() ? " and t.resolved_at is not null" : " and t.resolved_at is null");
        if (q.mentioned() != null) {
            sql.append(" and exists (select 1 from comment m where m.thread_id = t.id and m.deleted_at is null and :me = any(m.mentions))");
            params.put("me", q.mentioned());
        }
        sql.append(") x order by x.last_at desc, x.id desc limit :limit");
        params.put("limit", q.limit());
        return views(jdbc.sql(sql.toString()).params(params).query(this::head).list());
    }

    // ---- counts

    private static void addCount(Map<String, Integer> m, ResultSet rs) throws SQLException {
        m.put(rs.getString("addr"), rs.getInt("n"));
    }

    Map<Long, Map<String, Integer>> openCounts(long projectId, ItemType type, Long parentId) {
        Map<Long, Map<String, Integer>> out = new HashMap<>();
        var q = parentId == null ? jdbc.sql(OPEN_COUNTS_SQL).param(projectId).param(type.name())
                : jdbc.sql(OPEN_COUNTS_IN_PARENT_SQL).param(projectId).param(type.name()).param(parentId);
        q.query(rs -> {
            addCount(out.computeIfAbsent(rs.getLong("item_id"), k -> new LinkedHashMap<>()), rs);
        });
        return out;
    }

    /** One item's open threads by field; empty when none, or when the item (or its parent) is deleted. */
    Map<String, Integer> countsFor(long itemId) {
        return countsFor(List.of(itemId)).getOrDefault(itemId, new LinkedHashMap<>());
    }

    /** The open threads of each of the items by field, by item; an item without any, or deleted (or its parent), is left out. */
    Map<Long, Map<String, Integer>> countsFor(Collection<Long> itemIds) {
        Map<Long, Map<String, Integer>> out = new LinkedHashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("select i.id as item_id, " + ADDR + ", count(*) as n\n" + """
                from item i
                join comment_thread t on t.item_id = i.id and t.resolved_at is null
                left join item p on p.id = i.parent_id
                where i.id = any(?) and i.deleted_at is null and (i.parent_id is null or p.deleted_at is null) and\s""" + HAS_LIVE + """

                group by i.id, addr order by i.id, addr""").param(itemIds.toArray(Long[]::new)).query(rs -> {
            addCount(out.computeIfAbsent(rs.getLong("item_id"), k -> new LinkedHashMap<>()), rs);
        });
        return out;
    }

    /** Of the items, those the batch restored that have an open thread, with their counts. */
    Map<Long, Map<String, Integer>> restoredCounts(Collection<Long> itemIds, java.util.UUID batchId) {
        Map<Long, Map<String, Integer>> out = new LinkedHashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("select t.item_id, " + ADDR + ", count(*) as n\n" + """
                from comment_thread t
                where t.item_id = any(?) and t.resolved_at is null
                  and exists (select 1 from item_history h where h.item_id = t.item_id and h.batch_id = ? and h.op = 'RESTORE')
                  and\s""" + HAS_LIVE + """

                group by t.item_id, addr order by t.item_id""").param(itemIds.toArray(Long[]::new)).param(batchId).query(rs -> {
            addCount(out.computeIfAbsent(rs.getLong("item_id"), k -> new LinkedHashMap<>()), rs);
        });
        return out;
    }
}
