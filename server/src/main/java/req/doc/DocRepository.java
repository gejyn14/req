package req.doc;

import java.sql.Array;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.sql.Types;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.SqlParameterValue;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.link.ItemRef;
import req.meta.ItemType;
import req.item.ItemRepository;

/** The tables of V27__documents.sql. */
@Repository
class DocRepository {

    /** What the rules need of the item a document belongs to. {@code live}: neither it nor its parent is deleted. */
    record Facts(long itemId, long projectId, ItemType type, Long bizId, long createdBy, List<Long> ownerIds, boolean live) {}

    record Snapshot(long id, long seq, byte[] data) {}

    /**
     * The latest snapshot (null: none yet) and every update after it, oldest first; {@code head} is the last of them
     * (0: nothing stored) and {@code lastAt} when the last update came (null: none since the snapshot).
     */
    record Stored(Snapshot snapshot, List<byte[]> updates, long head, Instant lastAt) {}

    record Logged(long seq, byte[] data, long userId, Instant at) {}

    /** One kept snapshot as the 버전 기록 lists it. */
    record VersionRow(long id, long seq, Instant madeAt, long madeBy, List<Long> people, Instant firstAt, Instant lastAt, int bytes) {}

    record ReadableRow(long seq, String text, String json) {}

    record Hit(ItemRef item, String parentCode, String text) {}

    private static final String LIVE = "i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)";

    private final JdbcClient jdbc;

    DocRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    private static OffsetDateTime utc(Instant t) {
        return t.atOffset(ZoneOffset.UTC);
    }

    private static Instant instant(ResultSet rs, String column) throws SQLException {
        Timestamp t = rs.getTimestamp(column);
        return t == null ? null : t.toInstant();
    }

    Optional<Facts> facts(long itemId) {
        return jdbc.sql("select i.id, i.project_id, i.item_type, i.biz_id, i.created_by, i.owner_ids, " + LIVE + " as live"
                        + " from item i left join item p on p.id = i.parent_id where i.id = ?")
                .param(itemId)
                .query((rs, n) -> new Facts(rs.getLong(1), rs.getLong(2), ItemType.valueOf(rs.getString(3)), rs.getObject(4, Long.class),
                        rs.getLong(5), ItemRepository.longs(rs, "owner_ids"), rs.getBoolean(7)))
                .optional();
    }

    void ensure(long itemId) {
        jdbc.sql("insert into doc (item_id) values (?) on conflict do nothing").param(itemId).update();
    }

    /** Run inside one read-only transaction. */
    Stored stored(long itemId) {
        Snapshot s = latestSnapshot(itemId).orElse(null);
        List<Logged> rows = updates(itemId, s == null ? 0 : s.seq(), Long.MAX_VALUE);
        long head = rows.isEmpty() ? (s == null ? 0 : s.seq()) : rows.getLast().seq();
        return new Stored(s, rows.stream().map(Logged::data).toList(), head, rows.isEmpty() ? null : rows.getLast().at());
    }

    Optional<Snapshot> latestSnapshot(long itemId) {
        return jdbc.sql("select id, seq, data from doc_snapshot where item_id = ? order by seq desc limit 1").param(itemId)
                .query((rs, n) -> new Snapshot(rs.getLong(1), rs.getLong(2), rs.getBytes(3))).optional();
    }

    /**
     * The update the stored readable copy holds up to, and whether it is outdated: it came without markdown (sent before
     * V30) or without the drawing (before V32).
     */
    record ReadableState(long seq, boolean outdated) {}

    ReadableState readableState(long itemId) {
        return jdbc.sql("select readable_seq, readable is not null and (markdown = '' or drawing is null) from doc where item_id = ?")
                .param(itemId)
                .query((rs, n) -> new ReadableState(rs.getLong(1), rs.getBoolean(2))).optional().orElse(new ReadableState(0, false));
    }

    void append(long itemId, long seq, byte[] data, long userId, Instant at) {
        jdbc.sql("insert into doc_update (item_id, seq, data, user_id, at) values (?, ?, ?, ?, ?)")
                .param(itemId).param(seq).param(data).param(userId).param(utc(at)).update();
    }

    /** Claims kept per document; past it the oldest go, and their chips credit the copy's sender. */
    static final int MAX_CLAIMS = 10_000;

    /** {@code actor} put in @chips of {@code users} with the update stored as {@code seq} (or one stored before it). */
    void claim(long itemId, long seq, long actor, List<Long> users) {
        jdbc.sql("insert into doc_claim (item_id, seq, actor, users) values (?, ?, ?, ?::bigint[])")
                .param(itemId).param(seq).param(actor).param(arrayText(users)).update();
        jdbc.sql("""
                delete from doc_claim where item_id = ? and id <= (select id from doc_claim where item_id = ? order by id desc offset ? limit 1)""")
                .param(itemId).param(itemId).param(MAX_CLAIMS).update();
    }

    /** Who claimed each person named up to {@code seq}: the oldest claim naming them. */
    Map<Long, Long> claimed(long itemId, long seq) {
        Map<Long, Long> out = new java.util.HashMap<>();
        jdbc.sql("select c.actor, u.id from doc_claim c cross join unnest(c.users) as u(id) where c.item_id = ? and c.seq <= ? order by c.id")
                .param(itemId).param(seq).query((rs, n) -> Map.entry(rs.getLong(2), rs.getLong(1))).list()
                .forEach(e -> out.putIfAbsent(e.getKey(), e.getValue()));
        return out;
    }

    /** A readable copy up to {@code seq} holds what these claims named, or their chips went again: they are done. */
    void dropClaims(long itemId, long seq) {
        jdbc.sql("delete from doc_claim where item_id = ? and seq <= ?").param(itemId).param(seq).update();
    }

    /** Updates after {@code afterSeq} up to {@code upToSeq}, oldest first. */
    List<Logged> updates(long itemId, long afterSeq, long upToSeq) {
        return jdbc.sql("select seq, data, user_id, at from doc_update where item_id = ? and seq > ? and seq <= ? order by seq")
                .param(itemId).param(afterSeq).param(upToSeq)
                .query((rs, n) -> new Logged(rs.getLong(1), rs.getBytes(2), rs.getLong(3), instant(rs, "at"))).list();
    }

    /**
     * Keeps the snapshot and lets go of the updates the previous snapshot already covered ({@code trimUpTo}): the previous
     * snapshot and the updates after it still rebuild this one, should it be wrong. Run in one transaction.
     */
    void keep(long itemId, long seq, byte[] data, byte[] stateVector, long madeBy, Instant madeAt, List<Long> people, Instant firstAt,
            Instant lastAt, long trimUpTo) {
        jdbc.sql("""
                insert into doc_snapshot (item_id, seq, data, state_vector, made_by, made_at, people, first_at, last_at)
                values (?, ?, ?, ?, ?, ?, ?::bigint[], ?, ?)""")
                .param(itemId).param(seq).param(data).param(stateVector).param(madeBy).param(utc(madeAt)).param(arrayText(people))
                .param(firstAt == null ? null : utc(firstAt)).param(lastAt == null ? null : utc(lastAt)).update();
        if (trimUpTo > 0) jdbc.sql("delete from doc_update where item_id = ? and seq <= ?").param(itemId).param(trimUpTo).update();
    }

    private static String arrayText(List<Long> ids) {
        StringBuilder b = new StringBuilder("{");
        for (int i = 0; i < ids.size(); i++) b.append(i == 0 ? "" : ",").append(ids.get(i));
        return b.append('}').toString();
    }

    /** Newest first. */
    List<VersionRow> versions(long itemId) {
        return jdbc.sql("""
                select id, seq, made_at, made_by, people, first_at, last_at, length(data) as bytes
                from doc_snapshot where item_id = ? order by seq desc""")
                .param(itemId)
                .query((rs, n) -> new VersionRow(rs.getLong("id"), rs.getLong("seq"), instant(rs, "made_at"), rs.getLong("made_by"),
                        longs(rs.getArray("people")), instant(rs, "first_at"), instant(rs, "last_at"), rs.getInt("bytes")))
                .list();
    }


    private static List<Long> longs(Array a) throws SQLException {
        List<Long> out = new ArrayList<>();
        if (a == null) return out;
        for (Object o : (Object[]) a.getArray()) out.add(((Number) o).longValue());
        return out;
    }

    Optional<byte[]> snapshotData(long itemId, long id) {
        return jdbc.sql("select data from doc_snapshot where item_id = ? and id = ?").param(itemId).param(id)
                .query((rs, n) -> rs.getBytes(1)).optional();
    }

    /** A restore took the version's content at {@code at}. False: the document has no such version. */
    boolean markRestored(long itemId, long id, Instant at) {
        return jdbc.sql("update doc_snapshot set restored_at = ? where item_id = ? and id = ?").param(utc(at)).param(itemId).param(id).update() == 1;
    }

    // ---- thinning the versions

    /** A version as thinning reads it: {@code at} is what 버전 기록 shows, the time of its last update (else when it was kept). */
    record VersionTime(long id, long seq, Instant at, Instant restoredAt) {}

    record Deleted(int count, long bytes) {}

    /** The documents after {@code afterItemId}, in item id order. */
    List<Long> documentsAfter(long afterItemId, int limit) {
        return jdbc.sql("select item_id from doc where item_id > ? order by item_id limit ?").param(afterItemId).param(limit).query(Long.class).list();
    }

    /** Each document's versions, oldest first. */
    Map<Long, List<VersionTime>> versionTimes(Collection<Long> itemIds) {
        Map<Long, List<VersionTime>> out = new LinkedHashMap<>();
        jdbc.sql("""
                select item_id, id, seq, coalesce(last_at, made_at) as at, restored_at from doc_snapshot
                where item_id = any(?::bigint[]) order by item_id, seq""")
                .param(arrayText(List.copyOf(itemIds)))
                .query((rs, n) -> out.computeIfAbsent(rs.getLong("item_id"), k -> new ArrayList<>())
                        .add(new VersionTime(rs.getLong("id"), rs.getLong("seq"), instant(rs, "at"), instant(rs, "restored_at"))))
                .list();
        return out;
    }

    /** Deletes those versions, except one a restore came from at or after {@code restoredSince} and one a 기준선 keeps. */
    Deleted deleteVersions(List<Long> ids, Instant restoredSince) {
        return jdbc.sql("""
                with gone as (
                  delete from doc_snapshot s where s.id = any(?::bigint[]) and (s.restored_at is null or s.restored_at < ?)
                    and not exists (select 1 from baseline_doc b where b.snapshot_id = s.id)
                  returning length(s.data) + length(s.state_vector) as bytes)
                select count(*), coalesce(sum(bytes), 0) from gone""")
                .param(arrayText(ids)).param(utc(restoredSince))
                .query((rs, n) -> new Deleted(rs.getInt(1), rs.getLong(2))).single();
    }

    // ---- the readable copy

    /** Locks the document's row for the rest of the transaction. */
    Optional<ReadableRow> readableRow(long itemId) {
        return jdbc.sql("select readable_seq, text, readable::text from doc where item_id = ?").param(itemId)
                .query((rs, n) -> new ReadableRow(rs.getLong(1), rs.getString(2), rs.getString(3))).optional();
    }

    Optional<ReadableRow> lockReadable(long itemId) {
        return jdbc.sql("select readable_seq, text, readable::text from doc where item_id = ? for update").param(itemId)
                .query((rs, n) -> new ReadableRow(rs.getLong(1), rs.getString(2), rs.getString(3))).optional();
    }

    void saveReadable(long itemId, long seq, String json, String text, String searchText, String markdown, String drawing, long by,
            Instant at) {
        jdbc.sql("""
                update doc set readable = ?::jsonb, text = ?, search_text = ?, markdown = ?, drawing = ?::jsonb, readable_seq = ?,
                  readable_by = ?, readable_at = ?
                where item_id = ?""")
                .param(json).param(text).param(searchText).param(markdown).param(new SqlParameterValue(Types.VARCHAR, drawing)).param(seq)
                .param(by).param(utc(at)).param(itemId).update();
    }

    /** Who wrote the updates after {@code afterSeq} up to {@code upToSeq}, in the order they first did. */
    List<Long> authors(long itemId, long afterSeq, long upToSeq) {
        return jdbc.sql("""
                select user_id from doc_update where item_id = ? and seq > ? and seq <= ?
                group by user_id order by min(seq)""")
                .param(itemId).param(afterSeq).param(upToSeq).query(Long.class).list();
    }

    void insertHistory(long itemId, long userId, Instant at, String oldValue, String newValue, String cause) {
        jdbc.sql("insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value, cause) "
                        + "values (?, ?, ?, ?, 'UPDATE', 'document', ?::jsonb, ?::jsonb, ?)")
                .param(itemId).param(UUID.randomUUID()).param(userId).param(utc(at))
                .param(new SqlParameterValue(Types.VARCHAR, oldValue)).param(new SqlParameterValue(Types.VARCHAR, newValue))
                .param(new SqlParameterValue(Types.VARCHAR, cause)).update();
    }

    /** A readable copy, and the drawing that came with it (JSON; null when none came). */
    record Copy(String json, String text, String drawing) {}

    /** The readable copies of those items that have one. */
    Map<Long, Copy> readable(Collection<Long> itemIds) {
        Map<Long, Copy> out = new LinkedHashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("select item_id, readable::text, text, drawing::text from doc where item_id = any(?::bigint[]) and readable is not null")
                .param(arrayText(List.copyOf(itemIds)))
                .query((rs, n) -> out.put(rs.getLong(1), new Copy(rs.getString(2), rs.getString(3), rs.getString(4)))).list();
        return out;
    }

    Optional<String> text(long itemId) {
        return jdbc.sql("select text from doc where item_id = ?").param(itemId).query(String.class).optional();
    }

    // ---- the documents' export

    record Exported(long itemId, String code, String name, String markdown) {}

    /** The live items of the project and type among {@code ids} that have a stored copy, by id. */
    Map<Long, Exported> exported(long projectId, ItemType type, List<Long> ids) {
        Map<Long, Exported> out = new LinkedHashMap<>();
        jdbc.sql("""
                select i.id, i.code, i.name, d.markdown from item i join doc d on d.item_id = i.id left join item p on p.id = i.parent_id
                where i.project_id = ? and i.item_type = ? and i.id = any(?::bigint[]) and d.readable is not null and\s""" + LIVE)
                .param(projectId).param(type.name()).param(arrayText(ids))
                .query((rs, n) -> out.put(rs.getLong(1), new Exported(rs.getLong(1), rs.getString(2), rs.getString(3), rs.getString(4))))
                .list();
        return out;
    }

    /** The files of those attachments that are the item's own (removed ones too: the document still shows them), by id. */
    Map<Long, String> pictures(long itemId, Collection<Long> ids) {
        Map<Long, String> out = new LinkedHashMap<>();
        jdbc.sql("select id, sha256 from attachment where item_id = ? and id = any(?::bigint[])")
                .param(itemId).param(arrayText(List.copyOf(ids)))
                .query((rs, n) -> out.put(rs.getLong(1), rs.getString(2))).list();
        return out;
    }

    Optional<String> projectName(long projectId) {
        return jdbc.sql("select name from project where id = ?").param(projectId).query(String.class).optional();
    }

    // ---- search

    /** Until the transaction ends, plan each statement for its values (see req.search.SearchRepository#planForTheseValues). */
    void planForTheseValues() {
        jdbc.sql("set local plan_cache_mode = force_custom_plan").update();
    }

    /** Live items of the project whose readable text holds the escaped pattern, most recently written first. */
    List<Hit> search(long projectId, String like, int limit) {
        return jdbc.sql("""
                select i.id, i.item_type, i.code, i.name, i.origin, i.status, i.biz_id, p.code as parent_code, d.text
                from doc d join item i on i.id = d.item_id left join item p on p.id = i.parent_id
                where d.search_text ilike ? escape '\\' and i.project_id = ? and\s""" + LIVE + """
                 order by d.readable_at desc nulls last, i.id desc limit\s""" + limit)
                .param(like).param(projectId)
                .query((rs, n) -> {
                    long biz = rs.getLong("biz_id");
                    return new Hit(new ItemRef(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"),
                            rs.getString("origin"), rs.getString("status"), rs.wasNull() ? null : biz), rs.getString("parent_code"), rs.getString("text"));
                })
                .list();
    }
}
