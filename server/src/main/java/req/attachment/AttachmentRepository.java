package req.attachment;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Types;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.SqlParameterValue;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.meta.ItemType;
import tools.jackson.databind.ObjectWriter;
import tools.jackson.databind.json.JsonMapper;

/**
 * SQL for attachment and blob_file, plus the history rows an item's attachment change writes. An item's attachments
 * count only while they are not removed and the item is live (a child's parent too); those rules are in the queries
 * below and nowhere else. Public for {@link #liveForComments}, which the comment views use.
 */
@Repository
public class AttachmentRepository {

    /** An item as attachments need it. {@code live}: not deleted, and for a child neither is its parent. */
    record ItemInfo(long id, long projectId, ItemType type, Long parentId, boolean live) {}

    /** One stored attachment row. */
    record AttachmentRow(long id, long projectId, Long itemId, Long commentId, String sha256, String fileName, String contentType, long size,
            long uploadedBy, Instant removedAt) {}

    /** The item is live: not deleted, nor (for a child) its parent. Aliases {@code i} and {@code p}. */
    private static final String LIVE = "i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)";
    private static final String VIEW_COLS = """
            a.id, a.item_id, a.comment_id, a.file_name, a.content_type, a.size, a.uploaded_by, a.uploaded_at, a.removed_at, a.removed_by""";
    private static final String ROW_COLS = "a.id, a.project_id, a.item_id, a.comment_id, a.sha256, a.file_name, a.content_type, a.size, "
            + "a.uploaded_by, a.removed_at";

    private final JdbcClient jdbc;
    private final ObjectWriter writer;

    AttachmentRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.writer = json.writer();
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
        return jdbc.sql("select i.id, i.project_id, i.item_type, i.parent_id, (" + LIVE + ") as live "
                        + "from item i left join item p on p.id = i.parent_id where i.id = ?")
                .param(itemId)
                .query((rs, n) -> new ItemInfo(rs.getLong("id"), rs.getLong("project_id"), ItemType.valueOf(rs.getString("item_type")),
                        rs.getObject("parent_id", Long.class), rs.getBoolean("live")))
                .optional();
    }

    /**
     * Serializes the attachment changes of one item until the transaction ends, so the count each change reads (and
     * pushes) follows the commit order.
     */
    void lockItem(long itemId) {
        jdbc.sql("select pg_advisory_xact_lock(hashtextextended(?, 0))").param("attachments:" + itemId).query((rs, n) -> 1).list();
    }

    // ---- blobs

    /**
     * The blob's row, created or with {@code created_at} moved to now, and locked until the transaction ends: a GC
     * deleting it either finished first (its file is gone, so the upload puts its own) or waits and then sees it is
     * recent (BlobGc).
     */
    void upsertBlob(String sha256, long size, Instant now) {
        jdbc.sql("insert into blob_file (sha256, size, created_at) values (?, ?, ?) "
                        + "on conflict (sha256) do update set created_at = excluded.created_at")
                .param(sha256).param(size).param(utc(now)).update();
    }

    /**
     * Deletes the blob rows created before {@code cutoff} that no attachment, 화면 HTML file or 기획서 refers to, in one statement;
     * their rows stay locked until the caller's transaction ends. The deleted hashes.
     */
    List<String> deleteUnreferencedBlobs(Instant cutoff) {
        return jdbc.sql("delete from blob_file b where b.created_at < ? "
                        + "and not exists (select 1 from attachment a where a.sha256 = b.sha256) "
                        + "and not exists (select 1 from screen_html_file f where f.sha256 = b.sha256) "
                        + "and not exists (select 1 from deck_version v where v.sha256 = b.sha256) "
                        + "and not exists (select 1 from deck_slide s where s.image = b.sha256) "
                        + "and not exists (select 1 from deck_slide s where s.thumb = b.sha256) returning b.sha256")
                .param(utc(cutoff)).query(String.class).list();
    }

    // ---- attachments

    long insert(long projectId, Long itemId, Long commentId, String sha256, String fileName, String contentType, long size, long userId,
            Instant now) {
        return jdbc.sql("""
                        insert into attachment (project_id, item_id, comment_id, sha256, file_name, content_type, size, uploaded_by, uploaded_at)
                        values (?, ?, ?, ?, ?, ?, ?, ?, ?) returning id""")
                .param(projectId).param(new SqlParameterValue(Types.BIGINT, itemId)).param(new SqlParameterValue(Types.BIGINT, commentId))
                .param(sha256).param(fileName).param(contentType).param(size).param(userId).param(utc(now))
                .query(Long.class).single();
    }

    private static AttachmentRow row(ResultSet rs, int n) throws SQLException {
        return new AttachmentRow(rs.getLong("id"), rs.getLong("project_id"), rs.getObject("item_id", Long.class),
                rs.getObject("comment_id", Long.class), rs.getString("sha256"), rs.getString("file_name"), rs.getString("content_type"),
                rs.getLong("size"), rs.getLong("uploaded_by"), instant(rs, "removed_at"));
    }

    Optional<AttachmentRow> find(long id) {
        return jdbc.sql("select " + ROW_COLS + " from attachment a where a.id = ?").param(id).query(AttachmentRepository::row).optional();
    }

    /** Locked, so a remove and a restore of the same attachment cannot interleave. */
    Optional<AttachmentRow> lock(long id) {
        return jdbc.sql("select " + ROW_COLS + " from attachment a where a.id = ? for update").param(id).query(AttachmentRepository::row)
                .optional();
    }

    /** {@code at} null: restored. */
    void setRemoved(long id, Instant at, Long by) {
        Object when = at == null ? new SqlParameterValue(Types.TIMESTAMP_WITH_TIMEZONE, null) : utc(at);
        jdbc.sql("update attachment set removed_at = ?, removed_by = ? where id = ?")
                .param(when).param(new SqlParameterValue(Types.BIGINT, by)).param(id).update();
    }

    private static AttachmentView view(ResultSet rs, int n) throws SQLException {
        return new AttachmentView(rs.getLong("id"), rs.getObject("item_id", Long.class), rs.getObject("comment_id", Long.class),
                rs.getString("file_name"), rs.getString("content_type"), rs.getLong("size"), rs.getLong("uploaded_by"),
                instant(rs, "uploaded_at"), instant(rs, "removed_at"), rs.getObject("removed_by", Long.class));
    }

    Optional<AttachmentView> view(long id) {
        return jdbc.sql("select " + VIEW_COLS + " from attachment a where a.id = ?").param(id).query(AttachmentRepository::view).optional();
    }

    /** The item's own attachments, newest first: those not removed, or ({@code removed}) the removed ones. */
    List<AttachmentView> forItem(long itemId, boolean removed) {
        return jdbc.sql("select " + VIEW_COLS + " from attachment a where a.item_id = ? and a.removed_at is " + (removed ? "not null" : "null")
                + " order by a.id desc").param(itemId).query(AttachmentRepository::view).list();
    }

    /** The attachments not removed of each comment, in upload order; comments without any are left out. */
    public Map<Long, List<AttachmentView>> liveForComments(Collection<Long> commentIds) {
        Map<Long, List<AttachmentView>> out = new HashMap<>();
        if (commentIds.isEmpty()) return out;
        for (AttachmentView a : jdbc.sql("select " + VIEW_COLS + " from attachment a where a.comment_id = any(?) and a.removed_at is null "
                + "order by a.comment_id, a.id").param(commentIds.toArray(Long[]::new)).query(AttachmentRepository::view).list()) {
            out.computeIfAbsent(a.commentId(), k -> new ArrayList<>()).add(a);
        }
        return out;
    }

    // ---- counts

    /** The live items of one list (project, type) with attachments, and how many each has. One grouped query. */
    Map<Long, Integer> counts(long projectId, ItemType type, Long parentId) {
        Map<Long, Integer> out = new HashMap<>();
        var q = jdbc.sql("""
                select a.item_id, count(*) as n
                from attachment a
                join item i on i.id = a.item_id
                left join item p on p.id = i.parent_id
                where a.removed_at is null and a.project_id = ? and i.project_id = ? and i.item_type = ? and\s""" + LIVE
                + (parentId == null ? "" : " and i.parent_id = ?") + """

                group by a.item_id""").param(projectId).param(projectId).param(type.name());
        if (parentId != null) q = q.param(parentId);
        q.query(rs -> {
            out.put(rs.getLong("item_id"), rs.getInt("n"));
        });
        return out;
    }

    /** The item's attachments not removed; 0 when the item (or its parent) is deleted. */
    int countFor(long itemId) {
        return jdbc.sql("select count(*) from attachment a join item i on i.id = a.item_id left join item p on p.id = i.parent_id "
                + "where a.item_id = ? and a.removed_at is null and " + LIVE).param(itemId).query(Integer.class).single();
    }

    /** Of the items, those the batch restored that have attachments, with their counts. */
    Map<Long, Integer> restoredCounts(Collection<Long> itemIds, UUID batchId) {
        Map<Long, Integer> out = new LinkedHashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("""
                select a.item_id, count(*) as n
                from attachment a
                where a.item_id = any(?) and a.removed_at is null
                  and exists (select 1 from item_history h where h.item_id = a.item_id and h.batch_id = ? and h.op = 'RESTORE')
                group by a.item_id order by a.item_id""").param(itemIds.toArray(Long[]::new)).param(batchId).query(rs -> {
            out.put(rs.getLong("item_id"), rs.getInt("n"));
        });
        return out;
    }

    // ---- history

    /**
     * One UPDATE row on the item, field {@code attachments}, with {@code {id, fileName}} (a comment's file:
     * {@code {id, fileName, commentId}}) as the new value of an add (or a restore) and as the old value of a remove. Its
     * own batch id; the item's version does not change.
     */
    void insertHistory(long itemId, long userId, Instant at, long attachmentId, String fileName, Long commentId, boolean added) {
        var ref = new LinkedHashMap<String, Object>();
        ref.put("id", attachmentId);
        ref.put("fileName", fileName);
        if (commentId != null) ref.put("commentId", commentId);
        String value = writer.writeValueAsString(ref);
        jdbc.sql("insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value) "
                        + "values (?, ?, ?, ?, 'UPDATE', 'attachments', ?::jsonb, ?::jsonb)")
                .param(itemId).param(UUID.randomUUID()).param(userId).param(utc(at))
                .param(new SqlParameterValue(Types.VARCHAR, added ? null : value)).param(new SqlParameterValue(Types.VARCHAR, added ? value : null))
                .update();
    }
}
