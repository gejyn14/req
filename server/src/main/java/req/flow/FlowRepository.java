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
import req.auth.Role;
import req.meta.ItemType;
import req.item.ItemRepository;
import req.meta.LinkType;

/** SQL for confirm_round and confirm_recipient, and the item and link reads the flow decides on. */
@Repository
class FlowRepository {

    record FlowItem(long id, long projectId, ItemType type, String status, long createdBy, List<Long> ownerIds, Long bizId, Long parentId,
            boolean live, long version) {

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
    record RecipientRow(long userId, String name, boolean active, Role role, String answer, Instant answeredAt) {

        /** Still counts in the round: active, in a role that writes (O5). */
        boolean answers() {
            return active && role.writes();
        }

        String left() {
            return !active ? "비활성" : role.writes() ? null : role.label() + " 역할";
        }
    }

    /** A round a user still has to answer. */
    record Waiting(long projectId, long itemId, long roundId) {}

    private static final String ITEM_COLS = "i.id, i.project_id, i.item_type, i.status, i.created_by, i.owner_ids, i.biz_id, i.parent_id, i.deleted_at is null as live, i.version";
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
     * it may ask only ({@link #askable}), without the actor, by id. A 명세 written straight from an RFP 요구사항 refines no 요청:
     * then the RFP 요구사항's 현업 담당자 are asked.
     */
    List<Long> recipients(long baReqId, long actorId) {
        List<Long> writers = jdbc.sql("""
                select distinct b.created_by from link l
                  join item b on b.id = l.from_id
                  join app_user u on u.id = b.created_by
                where l.link_type = 'REFINES' and l.to_id = ? and b.deleted_at is null and u.active and u.role <> all(?)
                  and b.created_by <> ?
                order by 1""")
                .param(baReqId).param(Role.readers()).param(actorId).query(Long.class).list();
        if (!writers.isEmpty()) return writers;
        return jdbc.sql("""
                select distinct o.id from link l
                  join item g on g.id = l.from_id
                  cross join lateral unnest(g.owner_ids) as o(id)
                  join app_user u on u.id = o.id
                where l.link_type = 'GOAL_BA' and l.to_id = ? and g.deleted_at is null and u.active and u.role = ?
                  and o.id <> ?
                order by 1""")
                .param(baReqId).param(Role.BUSINESS.name()).param(actorId).query(Long.class).list();
    }

    /**
     * The live items each of {@code fromIds} links to by {@code type} (a roll-up's children: the BA 요구사항 refining a 현업
     * 요구사항, the 현업 요구사항 of an RFP 요구사항), by id, with their status ("" for none); every id has an entry.
     */
    Map<Long, Map<Long, String>> liveTo(LinkType type, Collection<Long> fromIds) {
        Map<Long, Map<Long, String>> out = new HashMap<>();
        for (Long id : fromIds) out.put(id, new HashMap<>());
        if (fromIds.isEmpty()) return out;
        jdbc.sql("""
                select l.from_id, a.id, coalesce(a.status, '') as status from link l join item a on a.id = l.to_id
                where l.link_type = ? and l.from_id = any(?) and a.deleted_at is null""")
                .param(type.name()).param(fromIds.toArray(Long[]::new))
                .query(rs -> {
                    out.get(rs.getLong("from_id")).put(rs.getLong("id"), rs.getString("status"));
                });
        return out;
    }

    /** The items linking to each of {@code toIds} by {@code type} (a roll-up's parents), deleted or not; only the ids with one have an entry. */
    Map<Long, List<Long>> fromOf(LinkType type, Collection<Long> toIds) {
        Map<Long, List<Long>> out = new HashMap<>();
        if (toIds.isEmpty()) return out;
        jdbc.sql("select l.to_id, l.from_id from link l where l.link_type = ? and l.to_id = any(?) order by l.from_id")
                .param(type.name()).param(toIds.toArray(Long[]::new))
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
                select c.user_id, u.display_name, u.active, u.role, c.answer, c.answered_at from confirm_recipient c
                  join app_user u on u.id = c.user_id
                where c.round_id = ? order by u.display_name, c.user_id""")
                .param(roundId)
                .query((rs, n) -> new RecipientRow(rs.getLong("user_id"), rs.getString("display_name"), rs.getBoolean("active"),
                        Role.valueOf(rs.getString("role")), rs.getString("answer"), instant(rs, "answered_at")))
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

    /** Which of these users a 확인요청 may ask: the active ones who write on items ({@link Role#writes()}). */
    Set<Long> askable(Collection<Long> userIds) {
        if (userIds.isEmpty()) return Set.of();
        return new HashSet<>(jdbc.sql("select id from app_user where id = any(?) and active and role <> all(?)")
                .param(userIds.toArray(Long[]::new)).param(Role.readers()).query(Long.class).list());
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
                rs.getLong("created_by"), ItemRepository.longs(rs, "owner_ids"), biz, parent, rs.getBoolean("live"), rs.getLong("version"));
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
