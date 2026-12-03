package req.flow;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Predicate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.flow.FlowView.UserRef;
import req.meta.BaReqStatus;
import req.meta.BizReqStatus;
import req.meta.ItemType;
import req.meta.WorkflowStatus;

/**
 * The {@link Progress} of 현업 요구사항, read for any number of them in four statements: the items, their status history
 * rows, the BA 요구사항 refining them, and the last 반려 of those at 반려.
 */
@Repository
public class ProgressReader {

    /** The status rows that start a 분석: 분석 시작, or a BA 요구사항 linked to it while it was 제출. */
    private static final Set<String> STARTS = Set.of(Action.START_ANALYSIS.name(), Auto.REFINES_ADDED.cause());
    private static final String REJECTED = Action.REJECT.comment("");

    private record Base(long id, String label, Instant updatedAt, UserRef owner, boolean ownerIsBa) {}

    /** One status row of the item's history: who moved it, whether they are a BA, when, to what, why. */
    record StatusRow(UserRef by, boolean byBa, Instant at, String status, String cause) {}

    private record Linked(String status, Instant updatedAt, UserRef owner) {}

    private final JdbcClient jdbc;

    ProgressReader(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** The 진행 of each of these 현업 요구사항 that exists, by id. */
    public Map<Long, Progress> of(Collection<Long> ids) {
        if (ids.isEmpty()) return Map.of();
        Long[] all = ids.toArray(Long[]::new);
        Map<Long, Base> bases = new LinkedHashMap<>();
        jdbc.sql("""
                select i.id, i.status, i.updated_at, i.owner_id, u.display_name as owner_name,
                    exists (select 1 from app_user b where b.id = any(i.owner_ids) and b.role = 'BA') as owner_is_ba
                from item i left join app_user u on u.id = i.owner_id where i.id = any(?) and i.item_type = 'BIZ_REQ'""")
                .param(all)
                .query(rs -> {
                    bases.put(rs.getLong("id"), new Base(rs.getLong("id"), rs.getString("status"), instant(rs, "updated_at"), ref(rs, "owner_id", "owner_name"),
                            rs.getBoolean("owner_is_ba")));
                });
        if (bases.isEmpty()) return Map.of();
        Long[] found = bases.keySet().toArray(Long[]::new);
        Map<Long, List<StatusRow>> history = new HashMap<>();
        jdbc.sql("""
                select h.item_id, h.changed_by, u.display_name, u.role = 'BA' as by_ba, h.changed_at, h.new_value #>> '{}' as status, h.cause
                from item_history h join app_user u on u.id = h.changed_by
                where h.item_id = any(?) and h.op = 'UPDATE' and h.field = 'status' order by h.item_id, h.id""")
                .param(found)
                .query(rs -> {
                    history.computeIfAbsent(rs.getLong("item_id"), k -> new ArrayList<>()).add(new StatusRow(
                            new UserRef(rs.getLong("changed_by"), rs.getString("display_name")), rs.getBoolean("by_ba"), instant(rs, "changed_at"),
                            rs.getString("status"), rs.getString("cause")));
                });
        Map<Long, List<Linked>> linked = new HashMap<>();
        jdbc.sql("""
                select l.from_id, a.status, a.updated_at, a.owner_id, u.display_name as owner_name
                from link l join item a on a.id = l.to_id left join app_user u on u.id = a.owner_id
                where l.link_type = 'REFINES' and l.from_id = any(?) and a.deleted_at is null order by l.from_id, l.id""")
                .param(found)
                .query(rs -> {
                    linked.computeIfAbsent(rs.getLong("from_id"), k -> new ArrayList<>())
                            .add(new Linked(rs.getString("status"), instant(rs, "updated_at"), ref(rs, "owner_id", "owner_name")));
                });
        Map<Long, FlowView.Rejection> rejections = rejections(bases.values().stream()
                .filter(b -> status(b) == BizReqStatus.REJECTED).map(Base::id).toArray(Long[]::new));

        Map<Long, Progress> out = new LinkedHashMap<>();
        for (Base b : bases.values()) {
            List<StatusRow> rows = history.getOrDefault(b.id(), List.of());
            List<Linked> bas = linked.getOrDefault(b.id(), List.of());
            BizReqStatus status = status(b);
            StatusRow submitted = last(rows, r -> BizReqStatus.SUBMITTED.label().equals(r.status()));
            StatusRow reached = last(rows, r -> status.label().equals(r.status()));
            StatusRow started = last(rows, r -> r.byBa() && BizReqStatus.ANALYZING.label().equals(r.status()) && STARTS.contains(r.cause()));
            UserRef firstOwner = bas.stream().map(Linked::owner).filter(Objects::nonNull).findFirst().orElse(null);
            Instant changed = bas.stream().map(Linked::updatedAt).reduce(b.updatedAt(), (x, y) -> y.isAfter(x) ? y : x);
            out.put(b.id(), new Progress(b.id(), status.label(), submitted == null ? null : submitted.at(), reached == null ? null : reached.at(),
                    analyst(b.ownerIsBa() ? b.owner() : null, started, firstOwner), counts(bas), rejections.get(b.id()), changed));
        }
        return out;
    }

    /**
     * The 담당 BA of a 현업 요구사항: its 담당자 when that is a BA (someone made them so, and the list shows them); else the
     * BA who last started its 분석; else, when no BA did (it was imported at its status, or an admin moved it), the 담당자
     * of the earliest linked live BA 요구사항 that has one. {@code since}: when that person started its 분석.
     */
    static Progress.Analyst analyst(UserRef baOwner, StatusRow started, UserRef firstLinkedOwner) {
        if (baOwner != null) return new Progress.Analyst(baOwner, started != null && started.by().id() == baOwner.id() ? started.at() : null);
        if (started != null) return new Progress.Analyst(started.by(), started.at());
        return firstLinkedOwner == null ? null : new Progress.Analyst(firstLinkedOwner, null);
    }

    /** The BA 요구사항 by status, in the statuses' order. */
    private static List<Progress.BaCount> counts(List<Linked> bas) {
        Map<BaReqStatus, Integer> n = new EnumMap<>(BaReqStatus.class);
        for (Linked l : bas) n.merge((BaReqStatus) WorkflowStatus.of(ItemType.BA_REQ, l.status()), 1, Integer::sum);
        return n.entrySet().stream().map(e -> new Progress.BaCount(e.getKey().label(), e.getValue())).toList();
    }

    /** The last live 반려 row comment of each item, with who wrote it and when. */
    private Map<Long, FlowView.Rejection> rejections(Long[] ids) {
        Map<Long, FlowView.Rejection> out = new HashMap<>();
        if (ids.length == 0) return out;
        jdbc.sql("""
                select distinct on (t.item_id) t.item_id, c.author_id, u.display_name, c.created_at, c.body
                from comment_thread t join comment c on c.thread_id = t.id join app_user u on u.id = c.author_id
                where t.item_id = any(?) and t.field is null and c.deleted_at is null and starts_with(c.body, ?)
                order by t.item_id, c.id desc""")
                .param(ids).param(REJECTED)
                .query(rs -> {
                    out.put(rs.getLong("item_id"), new FlowView.Rejection(new UserRef(rs.getLong("author_id"), rs.getString("display_name")),
                            instant(rs, "created_at"), rs.getString("body").substring(REJECTED.length())));
                });
        return out;
    }

    private static BizReqStatus status(Base b) {
        return (BizReqStatus) WorkflowStatus.of(ItemType.BIZ_REQ, b.label());
    }

    private static StatusRow last(List<StatusRow> rows, Predicate<StatusRow> which) {
        for (int i = rows.size() - 1; i >= 0; i--) if (which.test(rows.get(i))) return rows.get(i);
        return null;
    }

    private static UserRef ref(ResultSet rs, String id, String name) throws SQLException {
        long v = rs.getLong(id);
        return rs.wasNull() ? null : new UserRef(v, rs.getString(name));
    }

    private static Instant instant(ResultSet rs, String col) throws SQLException {
        OffsetDateTime t = rs.getObject(col, OffsetDateTime.class);
        return t == null ? null : t.toInstant();
    }
}
