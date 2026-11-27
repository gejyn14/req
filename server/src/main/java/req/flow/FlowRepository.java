package req.flow;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.meta.ItemType;

/** SQL for confirm_round and confirm_recipient, and the item and link reads the flow decides on. */
@Repository
class FlowRepository {

    record FlowItem(long id, long projectId, ItemType type, String status, long createdBy, Long bizId, Long parentId, boolean live,
            long version) {

        /** The stored status, "" when there is none. */
        String label() {
            return status == null ? "" : status;
        }
    }

    /** {@code note}: what the BA asked the recipients to look at; null without one. */
    record RoundRow(long id, long projectId, long itemId, int seq, long requestedBy, Instant requestedAt, String reason, String outcome,
            String note) {
        boolean open() {
            return outcome == null;
        }
    }

    /** {@code answer} null while waiting. */
    record RecipientRow(long userId, String name, boolean active, String answer, Instant answeredAt) {}

    /** A round a user still has to answer. */
    record Waiting(long projectId, long itemId, long roundId) {}

    private static final String ITEM_COLS = "i.id, i.project_id, i.item_type, i.status, i.created_by, i.biz_id, i.parent_id, i.deleted_at is null as live, i.version";
    private static final String ROUND_COLS = "r.id, r.project_id, r.item_id, r.seq, r.requested_by, r.requested_at, r.reason, r.outcome, r.note";

    private final JdbcClient jdbc;

    FlowRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** Item rows FOR UPDATE in ascending id order, the order BatchRun and LinkService lock in; any project. */
    List<FlowItem> lock(Collection<Long> ids) {
        if (ids.isEmpty()) return List.of();
        return jdbc.sql("select " + ITEM_COLS + " from item i where i.id = any(?) order by i.id for update")
                .param(ids.toArray(Long[]::new)).query(FlowRepository::item).list();
    }

    /** The keys of the item's stored fields: a blank value is not stored, so each one holds something. */
    Set<String> filled(long id) {
        return Set.copyOf(jdbc.sql("select jsonb_object_keys(fields) from item where id = ?").param(id).query(String.class).list());
    }

    Optional<FlowItem> find(long id) {
        return jdbc.sql("select " + ITEM_COLS + " from item i where i.id = ?").param(id).query(FlowRepository::item).optional();
    }

    /**
     * Who a 확인요청 of the BA 요구사항 asks (P3, O5): the distinct authors of the live 현업 요구사항 that it refines, those
     * it may ask only ({@link #askable}), without the actor, by id.
     */
    List<Long> recipients(long baReqId, long actorId) {
        return jdbc.sql("""
                select distinct b.created_by from link l
                  join item b on b.id = l.from_id
                  join app_user u on u.id = b.created_by
                where l.link_type = 'REFINES' and l.to_id = ? and b.deleted_at is null and u.active and u.role <> 'VIEWER'
                  and b.created_by <> ?
                order by 1""")
                .param(baReqId).param(actorId).query(Long.class).list();
    }

    /** The live BA 요구사항 that refine each 현업 요구사항, by id, with their status ("" for none); every id has an entry. */
    Map<Long, Map<Long, String>> liveLinkedBa(Collection<Long> bizIds) {
        Map<Long, Map<Long, String>> out = new HashMap<>();
        for (Long id : bizIds) out.put(id, new HashMap<>());
        if (bizIds.isEmpty()) return out;
        jdbc.sql("""
                select l.from_id, a.id, coalesce(a.status, '') as status from link l join item a on a.id = l.to_id
                where l.link_type = 'REFINES' and l.from_id = any(?) and a.deleted_at is null""")
                .param(bizIds.toArray(Long[]::new))
                .query(rs -> {
                    out.get(rs.getLong("from_id")).put(rs.getLong("id"), rs.getString("status"));
                });
        return out;
    }

    /** The 현업 요구사항 that each BA 요구사항 refines, deleted or not; only the BA ids with one have an entry. */
    Map<Long, List<Long>> refinesBizOf(Collection<Long> baIds) {
        Map<Long, List<Long>> out = new HashMap<>();
        if (baIds.isEmpty()) return out;
        jdbc.sql("select l.to_id, l.from_id from link l where l.link_type = 'REFINES' and l.to_id = any(?) order by l.from_id")
                .param(baIds.toArray(Long[]::new))
                .query(rs -> {
                    out.computeIfAbsent(rs.getLong("to_id"), k -> new ArrayList<>()).add(rs.getLong("from_id"));
                });
        return out;
    }

    /** Whether the 현업 요구사항 is refined by the BA 요구사항 now, and that one is live. */
    boolean refinesLive(long bizId, long baId) {
        return jdbc.sql("""
                select exists (select 1 from link l join item a on a.id = l.to_id
                  where l.link_type = 'REFINES' and l.from_id = ? and l.to_id = ? and a.deleted_at is null)""")
                .param(bizId).param(baId).query(Boolean.class).single();
    }

    /** The item's last live row comment that starts with {@code prefix}: who wrote it, when, and the text after it. */
    Optional<FlowView.Rejection> lastComment(long itemId, String prefix) {
        return jdbc.sql("""
                select c.author_id, u.display_name, c.created_at, c.body from comment_thread t join comment c on c.thread_id = t.id
                  join app_user u on u.id = c.author_id
                where t.item_id = ? and t.field is null and c.deleted_at is null and starts_with(c.body, ?) order by c.id desc limit 1""")
                .param(itemId).param(prefix)
                .query((rs, n) -> new FlowView.Rejection(new FlowView.UserRef(rs.getLong(1), rs.getString(2)), rs.getTimestamp(3).toInstant(),
                        rs.getString(4).substring(prefix.length())))
                .optional();
    }

    Optional<RoundRow> latestRound(long itemId) {
        return jdbc.sql("select " + ROUND_COLS + " from confirm_round r where r.item_id = ? order by r.seq desc limit 1")
                .param(itemId).query(FlowRepository::round).optional();
    }

    /** A new round asking {@code recipients}; its id. The caller holds the item's row lock, so seq cannot race. */
    long openRound(long projectId, long itemId, long requestedBy, Instant at, String reason, List<Long> recipients, String note) {
        long id = jdbc.sql("""
                insert into confirm_round (project_id, item_id, seq, requested_by, requested_at, reason, note)
                values (?, ?, (select coalesce(max(seq), 0) + 1 from confirm_round where item_id = ?), ?, ?, ?, ?) returning id""")
                .param(projectId).param(itemId).param(itemId).param(requestedBy).param(utc(at)).param(reason).param(note)
                .query(Long.class).single();
        jdbc.sql("insert into confirm_recipient (round_id, user_id) select ?, unnest(?::bigint[])")
                .param(id).param(recipients.toArray(Long[]::new)).update();
        return id;
    }

    /** The round's recipients by name, then id. */
    List<RecipientRow> recipientsOf(long roundId) {
        return jdbc.sql("""
                select c.user_id, u.display_name, u.active, c.answer, c.answered_at from confirm_recipient c
                  join app_user u on u.id = c.user_id
                where c.round_id = ? order by u.display_name, c.user_id""")
                .param(roundId)
                .query((rs, n) -> new RecipientRow(rs.getLong("user_id"), rs.getString("display_name"), rs.getBoolean("active"),
                        rs.getString("answer"), instant(rs, "answered_at")))
                .list();
    }

    void answer(long roundId, long userId, Flow.Answer answer, Long commentId, Instant at) {
        jdbc.sql("update confirm_recipient set answer = ?, answered_at = ?, comment_id = ? where round_id = ? and user_id = ?")
                .param(answer.name()).param(utc(at)).param(commentId).param(roundId).param(userId).update();
    }

    /** {@link #recipients} with their names, in the same order. */
    List<FlowView.UserRef> recipientRefs(long baReqId, long actorId) {
        List<Long> ids = recipients(baReqId, actorId);
        if (ids.isEmpty()) return List.of();
        return jdbc.sql("select id, display_name from app_user where id = any(?) order by id").param(ids.toArray(Long[]::new))
                .query((rs, n) -> new FlowView.UserRef(rs.getLong(1), rs.getString(2))).list();
    }

    /** Which of these users a 확인요청 may ask: the active ones who may write (a 조회 user only reads, so never answers). */
    Set<Long> askable(Collection<Long> userIds) {
        if (userIds.isEmpty()) return Set.of();
        return new HashSet<>(jdbc.sql("select id from app_user where id = any(?) and active and role <> 'VIEWER'")
                .param(userIds.toArray(Long[]::new)).query(Long.class).list());
    }

    /** The name and stored-field addresses of the item that an edit changed after its first 확인요청; empty before one. */
    Set<String> changedSinceFirstRound(long itemId) {
        return new HashSet<>(jdbc.sql("""
                select distinct h.field from item_history h join confirm_round r on r.item_id = h.item_id and r.seq = 1
                where h.item_id = ? and h.op = 'UPDATE' and h.changed_at > r.requested_at and (h.field = 'name' or starts_with(h.field, 'fields.'))""")
                .param(itemId).query(String.class).list());
    }

    /** The user's answer goes back to waiting. */
    void unanswer(long roundId, long userId) {
        jdbc.sql("update confirm_recipient set answer = null, answered_at = null, comment_id = null where round_id = ? and user_id = ?")
                .param(roundId).param(userId).update();
    }

    /** A round that ended opens again. */
    void reopen(long roundId) {
        jdbc.sql("update confirm_round set outcome = null, closed_at = null where id = ?").param(roundId).update();
    }

    /** The live 현업 요구사항 the BA 요구사항 refines, by id. */
    List<Long> liveRefined(long baId) {
        return jdbc.sql("""
                select l.from_id from link l join item h on h.id = l.from_id
                where l.link_type = 'REFINES' and l.to_id = ? and h.deleted_at is null order by l.from_id""")
                .param(baId).query(Long.class).list();
    }

    /** P3a: every answer of the round goes back to waiting; the users whose answer was cleared, by id. */
    List<Long> clearAnswers(long roundId) {
        return jdbc.sql("""
                update confirm_recipient set answer = null, answered_at = null, comment_id = null
                where round_id = ? and answer is not null returning user_id""")
                .param(roundId).query(Long.class).list().stream().sorted().toList();
    }

    void close(long roundId, Flow.Outcome outcome, Instant at) {
        jdbc.sql("update confirm_round set outcome = ?, closed_at = ? where id = ? and outcome is null")
                .param(outcome.name()).param(utc(at)).param(roundId).update();
    }

    /** The open rounds that wait for the user's answer. */
    List<Waiting> waitingFor(long userId) {
        return jdbc.sql("""
                select r.project_id, r.item_id, r.id from confirm_round r join confirm_recipient c on c.round_id = r.id
                where c.user_id = ? and c.answer is null and r.outcome is null order by r.item_id""")
                .param(userId).query((rs, n) -> new Waiting(rs.getLong(1), rs.getLong(2), rs.getLong(3))).list();
    }

    String userName(long userId) {
        return jdbc.sql("select display_name from app_user where id = ?").param(userId).query(String.class).optional().orElse("");
    }

    private static FlowItem item(ResultSet rs, int n) throws SQLException {
        long bizId = rs.getLong("biz_id");
        Long biz = rs.wasNull() ? null : bizId;
        long parentId = rs.getLong("parent_id");
        Long parent = rs.wasNull() ? null : parentId;
        return new FlowItem(rs.getLong("id"), rs.getLong("project_id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("status"),
                rs.getLong("created_by"), biz, parent, rs.getBoolean("live"), rs.getLong("version"));
    }

    private static RoundRow round(ResultSet rs, int n) throws SQLException {
        return new RoundRow(rs.getLong("id"), rs.getLong("project_id"), rs.getLong("item_id"), rs.getInt("seq"), rs.getLong("requested_by"),
                instant(rs, "requested_at"), rs.getString("reason"), rs.getString("outcome"), rs.getString("note"));
    }

    private static Instant instant(ResultSet rs, String col) throws SQLException {
        OffsetDateTime t = rs.getObject(col, OffsetDateTime.class);
        return t == null ? null : t.toInstant();
    }

    private static OffsetDateTime utc(Instant at) {
        return at.atOffset(ZoneOffset.UTC);
    }
}
