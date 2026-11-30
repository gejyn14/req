package req.status;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.inbox.Todo.Person;
import req.item.ItemLabel;
import req.meta.ItemType;
import req.status.StatusView.StatusCount;
import req.status.WeeklyReport.Waiting;
import req.status.WeeklyReport.Waits;

/** The reports' SQL: live requirements by status, the recorded history of a time span, and what waits now. */
@Repository
class StatusRepository {

    /** One thing a report counts: its kind, what counts once ({@code key}), the item as it is now, when and by whom. */
    record Event(Kind kind, String key, ItemLabel item, Long bizId, Long systemId, boolean deleted, Instant at, Person by, String detail) {}

    /** Which history rows to read: every kind, or only creates and status changes (the 현황 trend). */
    enum Rows {
        ALL("(h.op = 'CREATE' or h.field = 'status' or h.field = 'impact' or h.field like 'link.%')"),
        CREATED_OR_MOVED("(h.op = 'CREATE' or h.field = 'status')");

        /** Implies V25's item_history_report predicate, so the time range reads that index. */
        final String where;

        Rows(String where) {
            this.where = where;
        }
    }

    private final JdbcClient jdbc;

    StatusRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** The live 현업 요구사항, BA 요구사항 and IT 요건 by 업무, type and status, in these 업무 (empty: every 업무) and this 현행 시스템. */
    List<StatusCount> statuses(long projectId, Collection<Long> bizIds, Long systemId) {
        var q = jdbc.sql("""
                select i.biz_id, i.item_type, i.status, count(*)::int from item i
                where i.project_id = ? and i.item_type in ('BIZ_REQ', 'BA_REQ', 'IT_REQ') and i.deleted_at is null %s %s
                group by 1, 2, 3 order by 1 nulls last, 2, 3""".formatted(bizIds.isEmpty() ? "" : "and i.biz_id = any(?)", systemId == null ? "" : "and i.system_id = ?"))
                .param(projectId);
        if (!bizIds.isEmpty()) q = q.param(bizIds.toArray(Long[]::new));
        if (systemId != null) q = q.param(systemId);
        return q.query((rs, n) -> new StatusCount(rs.getObject(1, Long.class), ItemType.valueOf(rs.getString(2)), rs.getString(3), rs.getInt(4)))
                .list();
    }

    /**
     * The history rows of [from, to) that a kind counts, oldest first: a 현업 or BA 요구사항 created or moved to a counted
     * status, a link added (keyed by its type and ends, so its two rows count once), 영향확인 cleared.
     *
     * <p>The window is written into the statement, not bound. Bound, PostgreSQL's generic plan (from a statement's sixth
     * run on) takes any window for a few hundred rows and looks up the item of each history row one by one. When most of
     * the history lies in the window, as in a project's first weeks, the 현황's 8 weeks took 136 ms that way against
     * 41 ms planned for the window (docs/perf/phase4.md, R1 출시 시험).
     */
    List<Event> events(long projectId, Instant from, Instant to, Rows rows) {
        List<Event> out = new ArrayList<>();
        jdbc.sql("""
                select h.item_id, i.item_type, i.code, i.name, i.biz_id, i.system_id, i.deleted_at is not null as deleted, h.changed_at,
                  h.changed_by, u.display_name, h.op, h.field,
                  case when h.field = 'status' then h.new_value #>> '{}' end as status,
                  h.field like 'link.%%' and h.old_value is null and h.new_value is not null as linked,
                  case when h.field like 'link.%%' then (h.new_value ->> 'id')::bigint end as other_id,
                  case when h.field like 'link.%%' then h.new_value ->> 'code' end as other_code,
                  case when h.op = 'EVENT' then (select string_agg(s, ', ') from jsonb_array_elements_text(h.old_value -> 'sources') s) end as sources
                from item_history h join item i on i.id = h.item_id join app_user u on u.id = h.changed_by
                where h.changed_at >= %s and h.changed_at < %s and %s and i.project_id = ?
                  and (h.op <> 'CREATE' and h.field is distinct from 'status' or i.item_type in ('BIZ_REQ', 'BA_REQ'))
                order by h.id""".formatted(literal(from), literal(to), rows.where))
                .param(projectId)
                .query(rs -> {
                    ItemType type = ItemType.valueOf(rs.getString("item_type"));
                    Kind kind = Kind.of(rs.getString("op"), rs.getString("field"), type, rs.getString("status"), rs.getBoolean("linked"));
                    if (kind == null) return;
                    long id = rs.getLong("item_id");
                    String key;
                    String detail = null;
                    if (kind == Kind.LINKED) {
                        long other = rs.getLong("other_id");
                        key = rs.getString("field") + ":" + Math.min(id, other) + ":" + Math.max(id, other);
                        detail = rs.getString("other_code");
                    } else {
                        key = String.valueOf(id);
                        if (kind == Kind.IMPACT_CLEARED) detail = rs.getString("sources");
                    }
                    out.add(new Event(kind, key, label(rs, id, type), rs.getObject("biz_id", Long.class), rs.getObject("system_id", Long.class),
                            rs.getBoolean("deleted"), instant(rs, "changed_at"), new Person(rs.getLong("changed_by"), rs.getString("display_name")),
                            detail));
                });
        return out;
    }

    /** The 영향확인 flags that opened in [from, to), oldest first, keyed by the flagged item; the source's code as detail. */
    List<Event> raises(long projectId, Instant from, Instant to) {
        return jdbc.sql("""
                select r.item_id, i.item_type, i.code, i.name, i.biz_id, i.system_id, i.deleted_at is not null as deleted, r.at,
                  r.actor_id, u.display_name, s.code as source
                from impact_raise r join item i on i.id = r.item_id join item s on s.id = r.source_id join app_user u on u.id = r.actor_id
                where r.project_id = ? and r.at >= ? and r.at < ?
                order by r.at, r.item_id, r.source_id""")
                .param(projectId).param(utc(from)).param(utc(to))
                .query((rs, n) -> {
                    long id = rs.getLong("item_id");
                    return new Event(Kind.IMPACT_RAISED, String.valueOf(id), label(rs, id, ItemType.valueOf(rs.getString("item_type"))),
                            rs.getObject("biz_id", Long.class), rs.getObject("system_id", Long.class), rs.getBoolean("deleted"), instant(rs, "at"),
                            new Person(rs.getLong("actor_id"), rs.getString("display_name")), rs.getString("source"));
                })
                .list();
    }

    /** The open 확인요청 on live BA 요구사항 of these 업무 (empty: every 업무), the longest open first, with who still has to answer. */
    Waits confirmWaiting(long projectId, Collection<Long> bizIds, int limit) {
        int[] total = {0};
        var q = jdbc.sql("""
                select i.id, i.item_type, i.code, i.name, i.biz_id, r.requested_at, r.requested_by, u.display_name, count(*) over () as total,
                  (select '확인 대기: ' || string_agg(w.display_name, ', ' order by w.display_name, w.id) from confirm_recipient c
                     join app_user w on w.id = c.user_id where c.round_id = r.id and c.answer is null and w.active) as note
                from confirm_round r join item i on i.id = r.item_id join app_user u on u.id = r.requested_by
                where r.project_id = ? and r.outcome is null and i.deleted_at is null %s
                order by r.requested_at, r.id limit ?""".formatted(bizIds.isEmpty() ? "" : "and i.biz_id = any(?)"))
                .param(projectId);
        if (!bizIds.isEmpty()) q = q.param(bizIds.toArray(Long[]::new));
        List<Waiting> rows = q.param(limit).query((rs, n) -> {
            total[0] = rs.getInt("total");
            return new Waiting(label(rs, rs.getLong("id"), ItemType.valueOf(rs.getString("item_type"))), rs.getObject("biz_id", Long.class),
                    instant(rs, "requested_at"), new Person(rs.getLong("requested_by"), rs.getString("display_name")), rs.getString("note"));
        }).list();
        return new Waits(rows, total[0]);
    }

    /**
     * The live items (whose parent, if any, is live) of these 업무 with open 영향확인 flags, the longest open first, with
     * their sources by code. A flag is open since its last raise; one that opened before impact_raise began has none and
     * counts from its newest change.
     */
    Waits impactWaiting(long projectId, Collection<Long> bizIds, int limit) {
        int[] total = {0};
        var q = jdbc.sql("""
                with open as (
                  select f.item_id, s.code as source,
                    coalesce((select max(x.at) from impact_raise x where x.item_id = f.item_id and x.source_id = f.source_id), f.at) as since
                  from impact_flag f join item i on i.id = f.item_id left join item p on p.id = i.parent_id join item s on s.id = f.source_id
                  where f.project_id = ? and i.deleted_at is null and (p.id is null or p.deleted_at is null) %s),
                per as (
                  select item_id, min(since) as since, string_agg(source, ', ' order by source) as sources, count(*) over () as total from open
                  group by item_id order by min(since), item_id limit ?)
                select i.id, i.item_type, i.code, i.name, i.biz_id, per.since, per.sources, per.total from per join item i on i.id = per.item_id
                order by per.since, per.item_id""".formatted(bizIds.isEmpty() ? "" : "and i.biz_id = any(?)"))
                .param(projectId);
        if (!bizIds.isEmpty()) q = q.param(bizIds.toArray(Long[]::new));
        List<Waiting> rows = q.param(limit).query((rs, n) -> {
            total[0] = rs.getInt("total");
            return new Waiting(label(rs, rs.getLong("id"), ItemType.valueOf(rs.getString("item_type"))), rs.getObject("biz_id", Long.class),
                    instant(rs, "since"), null, "원인: " + rs.getString("sources"));
        }).list();
        return new Waits(rows, total[0]);
    }

    // ---- the 현황's record (V35)

    /** The projects with no night's record of the day, in id order. */
    List<Long> projectsWithoutNight(LocalDate day) {
        return jdbc.sql("""
                select p.id from project p
                where not exists (select 1 from status_record r where r.project_id = p.id and r.day = ? and r.baseline_id is null)
                order by p.id""").param(day).query(Long.class).list();
    }

    /** The night's record of the day, unless one is there already; whether this one was kept. */
    boolean insertNight(long projectId, LocalDate day, Instant at, String numbers) {
        return jdbc.sql("""
                insert into status_record (project_id, day, taken_at, numbers) values (?, ?, ?, ?::jsonb)
                on conflict (project_id, day) where baseline_id is null do nothing""")
                .param(projectId).param(day).param(utc(at)).param(numbers).update() == 1;
    }

    void insertBaseline(long projectId, long baselineId, LocalDate day, Instant at, String numbers) {
        jdbc.sql("insert into status_record (project_id, day, baseline_id, taken_at, numbers) values (?, ?, ?, ?, ?::jsonb)")
                .param(projectId).param(day).param(baselineId).param(utc(at)).param(numbers).update();
    }

    /** A record: when it read its numbers, and the numbers as kept (StatusNumbers JSON). */
    record Kept(Instant takenAt, String numbers) {}

    /** The project's night's record of the day. */
    Optional<Kept> night(long projectId, LocalDate day) {
        return jdbc.sql("select taken_at, numbers::text from status_record where project_id = ? and day = ? and baseline_id is null")
                .param(projectId).param(day).query((rs, n) -> new Kept(instant(rs, "taken_at"), rs.getString(2))).optional();
    }

    /** The record a 기준선 took. */
    Optional<Kept> ofBaseline(long baselineId) {
        return jdbc.sql("select taken_at, numbers::text from status_record where baseline_id = ?")
                .param(baselineId).query((rs, n) -> new Kept(instant(rs, "taken_at"), rs.getString(2))).optional();
    }

    /** The day of the project's first night's record; none before the first. */
    Optional<LocalDate> recordedSince(long projectId) {
        return jdbc.sql("select day from status_record where project_id = ? and baseline_id is null order by day limit 1").param(projectId)
                .query(LocalDate.class).optional();
    }

    /** When the record began (V25's recorded_since). */
    Optional<Instant> recordedSince(String what) {
        return jdbc.sql("select since from recorded_since where what = ?").param(what).query(OffsetDateTime.class).optional()
                .map(OffsetDateTime::toInstant);
    }

    private static ItemLabel label(ResultSet rs, long id, ItemType type) throws SQLException {
        return new ItemLabel(id, type, rs.getString("code"), rs.getString("name"));
    }

    private static Instant instant(ResultSet rs, String col) throws SQLException {
        OffsetDateTime t = rs.getObject(col, OffsetDateTime.class);
        return t == null ? null : t.toInstant();
    }

    private static OffsetDateTime utc(Instant t) {
        return t.atOffset(ZoneOffset.UTC);
    }

    /** A whole second (a week's bound) as SQL that the planner folds to a constant. */
    private static String literal(Instant t) {
        if (t.getNano() != 0) throw new IllegalArgumentException("not a whole second: " + t);
        return "to_timestamp(" + t.getEpochSecond() + ")";
    }
}
