package req.inbox;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Predicate;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.change.Summary;
import req.item.ItemLabel;
import req.meta.ItemType;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

/** SQL of the {@code notification} table. */
@Repository
class InboxRepository {

    /** A note to upsert; a new row starts at {@code since}, the oldest note it counts. */
    record Write(Note note, Instant since) {}

    /** One user's rows in a project that an upsert wrote or updated. */
    record Touched(long userId, long projectId) {}

    /** A notification as the bell reads it, with the names its sentence needs. */
    record Row(long id, NoteKind kind, ItemLabel item, long actorId, String actorName, int count, Map<String, Object> detail, Instant at,
            boolean read, Summary summary) {}

    private static final TypeReference<Map<String, Object>> DETAIL = new TypeReference<>() {};

    /** The predicate of the partial unique index notification_coalesce, from the kinds that coalesce. */
    private static final String COALESCING = kinds(NoteKind::coalesces);
    /** The last column of notification_coalesce, Note#about, written as V50 writes it: otherwise no index matches the upsert. */
    private static final String ABOUT = "case when " + kinds(k -> k.per() == NoteKind.Per.ACTOR) + " then actor_id else item_id end";
    /** The second column of notification_coalesce, Note#row, written as V50 writes it. */
    private static final String ROW = "case when kind = 'CHANGE' and detail->>'reset' is null then 'IMPACT' else kind end";
    private static final String[] REPLACING = Arrays.stream(NoteKind.values()).filter(k -> k.repeat() == NoteKind.Repeat.REPLACE_COUNT)
            .map(Enum::name).toArray(String[]::new);

    /**
     * Rows go in the order given (the caller sorts them by notification_coalesce's key, so two writers lock existing rows
     * in one order). While a row is unread a coalescing note updates it: its count is added, or replaced for REPLACE_COUNT
     * kinds; the newest note by time gives the item, the actor and the detail. A summary many notes share (one source's
     * 영향확인 to each owner) is folded once. A note joining another kind's row (Note#row) takes that row's kind when
     * it is the REPLACE_COUNT one, and leaves its count alone when it is not.
     */
    private static final String UPSERT = """
            with u as (
                select * from unnest(?::bigint[], ?::bigint[], ?::text[], ?::bigint[], ?::bigint[], ?::int[], ?::text[], ?::timestamptz[],
                    ?::timestamptz[], ?::text[]) with ordinality u(user_id, project_id, kind, item_id, actor_id, count, detail, since, at, summary, n)),
            said(summary, kept) as (
                select d.summary, change_summary(null, d.summary::jsonb) from (select distinct summary from u where summary is not null) d)
            insert into notification (user_id, project_id, kind, item_id, actor_id, count, detail, created_at, updated_at, summary)
            select u.user_id, u.project_id, u.kind, u.item_id, u.actor_id, u.count, u.detail::jsonb, u.since, u.at, s.kept
            from u left join said s on s.summary = u.summary
            order by u.n
            on conflict (user_id, (%s), (%s)) where read_at is null and %s do update set
              kind = case when excluded.kind = any(?::text[]) then excluded.kind else notification.kind end,
              count = case when excluded.kind = any(?::text[]) then excluded.count when notification.kind = any(?::text[]) then notification.count
                else notification.count + excluded.count end,
              item_id = case when excluded.updated_at >= notification.updated_at then excluded.item_id else notification.item_id end,
              actor_id = case when excluded.updated_at >= notification.updated_at then excluded.actor_id else notification.actor_id end,
              detail = case when excluded.updated_at >= notification.updated_at then excluded.detail else notification.detail end,
              summary = case when excluded.kind = any(?::text[]) then excluded.summary
                else change_summary(notification.summary, excluded.summary) end,
              updated_at = greatest(excluded.updated_at, notification.updated_at)
            returning user_id, project_id""".formatted(ROW, ABOUT, COALESCING);

    private static final String ROW_COLS = """
            n.id, n.kind, n.item_id, i.item_type, i.code, i.name, n.actor_id, u.display_name, n.count, n.detail, n.updated_at,
            n.read_at is not null as read, ch.code as child_code, split_part(cm.body, E'\\n', 1) as comment_line, n.summary::text as summary""";
    /** The item, the actor, the child a CHANGE names (detail.childId), and the live comment a thread's note is about. */
    private static final String ROW_JOINS = " join item i on i.id = n.item_id join app_user u on u.id = n.actor_id"
            + " left join item ch on ch.id = (n.detail->>'childId')::bigint"
            + " left join comment cm on cm.id = (n.detail->>'commentId')::bigint and cm.deleted_at is null";

    private final JdbcClient jdbc;
    private final JsonMapper json;

    InboxRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    private static String kinds(Predicate<NoteKind> which) {
        return Arrays.stream(NoteKind.values()).filter(which).map(k -> "'" + k.name() + "'").collect(Collectors.joining(",", "kind in (", ")"));
    }

    List<Touched> upsert(List<Write> writes) {
        if (writes.isEmpty()) return List.of();
        List<Note> notes = writes.stream().map(Write::note).toList();
        return jdbc.sql(UPSERT)
                .param(notes.stream().map(Note::userId).toArray(Long[]::new))
                .param(notes.stream().map(Note::projectId).toArray(Long[]::new))
                .param(notes.stream().map(n -> n.kind().name()).toArray(String[]::new))
                .param(notes.stream().map(Note::itemId).toArray(Long[]::new))
                .param(notes.stream().map(Note::actorId).toArray(Long[]::new))
                .param(notes.stream().map(Note::count).toArray(Integer[]::new))
                .param(notes.stream().map(n -> json.writeValueAsString(n.detail())).toArray(String[]::new))
                .param(writes.stream().map(w -> w.since().toString()).toArray(String[]::new))
                .param(notes.stream().map(n -> n.at().toString()).toArray(String[]::new))
                .param(notes.stream().map(n -> Summary.json(n.summary())).toArray(String[]::new))
                .param(REPLACING)
                .param(REPLACING)
                .param(REPLACING)
                .param(REPLACING)
                .query((rs, n) -> new Touched(rs.getLong(1), rs.getLong(2)))
                .list();
    }

    /** The active users among the ids. */
    Set<Long> active(Collection<Long> userIds) {
        if (userIds.isEmpty()) return Set.of();
        return Set.copyOf(jdbc.sql("select id from app_user where id = any(?) and active").param(userIds.toArray(Long[]::new)).query(Long.class).list());
    }

    /** Unread rows per user of the project; 0 for a user with none. */
    Map<Long, Integer> unread(long projectId, Collection<Long> userIds) {
        Map<Long, Integer> out = new HashMap<>();
        for (Long u : userIds) out.put(u, 0);
        if (userIds.isEmpty()) return out;
        jdbc.sql("select user_id, count(*)::int from notification where project_id = ? and user_id = any(?) and read_at is null group by user_id")
                .param(projectId).param(userIds.toArray(Long[]::new))
                .query(rs -> {
                    out.put(rs.getLong(1), rs.getInt(2));
                });
        return out;
    }

    /** Each user's newest unread row of the project, by user; a user with none is left out. */
    Map<Long, Row> newestUnread(long projectId, Collection<Long> userIds) {
        Map<Long, Row> out = new HashMap<>();
        if (userIds.isEmpty()) return out;
        jdbc.sql("""
                select x.user_id as for_user, %s
                from unnest(?::bigint[]) x(user_id)
                  cross join lateral (select * from notification n where n.user_id = x.user_id and n.project_id = ? and n.read_at is null
                    order by n.updated_at desc, n.id desc limit 1) n
                """.formatted(ROW_COLS) + ROW_JOINS)
                .param(userIds.toArray(Long[]::new)).param(projectId)
                .query(rs -> {
                    out.put(rs.getLong("for_user"), row(rs, 0));
                });
        return out;
    }

    /** Newest first by (updated_at, id); {@code before} null for the first page; at most {@code limit} rows. */
    List<Row> page(long userId, long projectId, Cursor before, int limit) {
        String after = before == null ? "" : " and (n.updated_at, n.id) < (?, ?)";
        var q = jdbc.sql("select " + ROW_COLS + " from notification n" + ROW_JOINS + " where n.user_id = ? and n.project_id = ?" + after
                        + " order by n.updated_at desc, n.id desc limit ?")
                .param(userId).param(projectId);
        if (before != null) q = q.param(utc(before.at())).param(before.id());
        return q.param(limit).query(this::row).list();
    }

    /** The user's notification, if it is the user's. */
    Optional<Row> row(long userId, long notificationId) {
        return jdbc.sql("select " + ROW_COLS + " from notification n" + ROW_JOINS + " where n.id = ? and n.user_id = ?")
                .param(notificationId).param(userId).query(this::row).optional();
    }

    /** An item, and its parent when it is a child. */
    record Placed(ItemLabel item, ItemLabel parent) {}

    /** The items that exist among the ids, by id. */
    Map<Long, Placed> placed(Collection<Long> itemIds) {
        Map<Long, Placed> out = new HashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("""
                select i.id, i.item_type, i.code, i.name, p.id as p_id, p.item_type as p_type, p.code as p_code, p.name as p_name
                from item i left join item p on p.id = i.parent_id where i.id = any(?)""")
                .param(itemIds.toArray(Long[]::new))
                .query(rs -> {
                    ItemLabel parent = rs.getObject("p_id") == null ? null
                            : new ItemLabel(rs.getLong("p_id"), ItemType.valueOf(rs.getString("p_type")), rs.getString("p_code"), rs.getString("p_name"));
                    out.put(rs.getLong("id"), new Placed(new ItemLabel(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"),
                            rs.getString("name")), parent));
                });
        return out;
    }

    /** The project of the user's notification, if it is the user's. */
    Optional<Long> projectOf(long userId, long notificationId) {
        return jdbc.sql("select project_id from notification where id = ? and user_id = ?").param(notificationId).param(userId)
                .query(Long.class).optional();
    }

    int read(long userId, long notificationId, Instant at) {
        return jdbc.sql("update notification set read_at = ? where id = ? and user_id = ? and read_at is null")
                .param(utc(at)).param(notificationId).param(userId).update();
    }

    /** The users' unread notes of the kind on these items are read; the users whose count changed. */
    Set<Long> readOf(NoteKind kind, Map<Long, Set<Long>> itemsByUser, Instant at) {
        List<Long> users = new ArrayList<>();
        List<Long> itemIds = new ArrayList<>();
        itemsByUser.forEach((user, ids) -> ids.forEach(id -> {
            users.add(user);
            itemIds.add(id);
        }));
        if (users.isEmpty()) return Set.of();
        return new HashSet<>(jdbc.sql("""
                update notification n set read_at = ? from unnest(?::bigint[], ?::bigint[]) x(user_id, item_id)
                where n.user_id = x.user_id and n.item_id = x.item_id and n.kind = ? and n.read_at is null returning n.user_id""")
                .param(utc(at)).param(users.toArray(Long[]::new)).param(itemIds.toArray(Long[]::new)).param(kind.name())
                .query(Long.class).list());
    }

    int readAll(long userId, long projectId, Instant at) {
        return jdbc.sql("update notification set read_at = ? where user_id = ? and project_id = ? and read_at is null")
                .param(utc(at)).param(userId).param(projectId).update();
    }

    /**
     * The user's unread IMPACT rows of these sources take the counts given; a source at 0 has nothing left to re-check,
     * so its row is read (keeping the count it last told).
     */
    int recountImpact(long userId, long projectId, Map<Long, Integer> openBySource, Instant at) {
        if (openBySource.isEmpty()) return 0;
        Long[] sources = openBySource.keySet().toArray(Long[]::new);
        Integer[] counts = Arrays.stream(sources).map(openBySource::get).toArray(Integer[]::new);
        return jdbc.sql("""
                update notification n set count = case when c.open = 0 then n.count else c.open end,
                  read_at = case when c.open = 0 then ?::timestamptz end
                from unnest(?::bigint[], ?::int[]) c(item_id, open)
                where n.user_id = ? and n.project_id = ? and n.kind = 'IMPACT' and n.read_at is null and n.item_id = c.item_id""")
                .param(utc(at)).param(sources).param(counts).param(userId).param(projectId).update();
    }

    // ---- Reminders

    /** A reminder due: the user, the item, the days it has waited and who asked (the note's actor). */
    record Due(long userId, long projectId, long itemId, long actorId, int days) {}

    private static final String LAST_REMINDER = """
            and not exists (select 1 from notification n where n.user_id = %s and n.kind = ? and n.item_id = %s
              and (n.updated_at at time zone 'Asia/Seoul')::date > ?::date - p.remind_days)""";

    /**
     * The open rounds' recipients who have not answered for the project's days or more and were not reminded in the last
     * that many days (read or not), counted in Seoul days from the day the round was asked. Not the asker, not a
     * deactivated user, not a deleted item, nothing where the project sets 0.
     */
    List<Due> dueConfirms(LocalDate today) {
        return jdbc.sql("""
                select cr.user_id, r.project_id, r.item_id, r.requested_by, (?::date - (r.requested_at at time zone 'Asia/Seoul')::date) as days
                from confirm_recipient cr join confirm_round r on r.id = cr.round_id
                  join project p on p.id = r.project_id join item i on i.id = r.item_id and i.deleted_at is null
                  join app_user u on u.id = cr.user_id and u.active
                where cr.answer is null and r.outcome is null and p.remind_days > 0 and cr.user_id <> r.requested_by
                  and ?::date - (r.requested_at at time zone 'Asia/Seoul')::date >= p.remind_days
                """ + LAST_REMINDER.formatted("cr.user_id", "r.item_id") + " order by cr.user_id, r.item_id")
                .param(today.toString()).param(today.toString()).param(NoteKind.CONFIRM_REMINDER.name()).param(today.toString())
                .query((rs, n) -> new Due(rs.getLong(1), rs.getLong(2), rs.getLong(3), rs.getLong(4), rs.getInt(5))).list();
    }

    /**
     * The live items with an open 영향확인 flag, by their 담당, from the oldest flag: the same rules as {@link #dueConfirms};
     * the note's actor is who made that oldest change, and a flag the 담당 raised themselves is not counted.
     */
    List<Due> dueImpacts(LocalDate today) {
        return jdbc.sql("""
                select o.owner_id, f.project_id, f.item_id, (array_agg(f.actor_id order by f.at, f.source_id))[1] as actor,
                  (?::date - (min(f.at) at time zone 'Asia/Seoul')::date) as days
                from impact_flag f join item i on i.id = f.item_id and i.deleted_at is null
                  cross join unnest(i.owner_ids) o(owner_id)
                  join project p on p.id = f.project_id join app_user u on u.id = o.owner_id and u.active
                where p.remind_days > 0 and f.actor_id <> o.owner_id
                """ + LAST_REMINDER.formatted("o.owner_id", "f.item_id") + """

                group by o.owner_id, f.project_id, f.item_id, p.remind_days
                having ?::date - (min(f.at) at time zone 'Asia/Seoul')::date >= p.remind_days
                order by o.owner_id, f.item_id""")
                .param(today.toString()).param(NoteKind.IMPACT_REMINDER.name()).param(today.toString()).param(today.toString())
                .query((rs, n) -> new Due(rs.getLong(1), rs.getLong(2), rs.getLong(3), rs.getLong(4), rs.getInt(5))).list();
    }

    /** Takes the job's lock for this transaction; false when another app node holds it. */
    boolean tryRemindersLock() {
        return Boolean.TRUE.equals(jdbc.sql("select pg_try_advisory_xact_lock(hashtext('req.inbox.Reminders'))").query(Boolean.class).single());
    }

    /**
     * Reads the unread reminders whose wait is over: a 확인요청 the user answered or whose round ended or whose item is gone, an
     * 영향확인 no flag of which is left. The users and projects they were in.
     */
    List<Touched> readSettledReminders(Instant at) {
        return jdbc.sql("""
                update notification n set read_at = ?::timestamptz
                where n.read_at is null and (
                  (n.kind = 'CONFIRM_REMINDER' and not exists (select 1 from confirm_recipient cr join confirm_round r on r.id = cr.round_id
                     join item i on i.id = r.item_id and i.deleted_at is null
                     where cr.user_id = n.user_id and r.item_id = n.item_id and r.outcome is null and cr.answer is null))
                  or (n.kind = 'IMPACT_REMINDER' and not exists (select 1 from impact_flag f join item i on i.id = f.item_id and i.deleted_at is null
                     where f.item_id = n.item_id and n.user_id = any(i.owner_ids))))
                returning n.user_id, n.project_id""")
                .param(utc(at).toString()).query((rs, n) -> new Touched(rs.getLong(1), rs.getLong(2))).list();
    }

    int purge(Instant readBefore) {
        return jdbc.sql("delete from notification where read_at < ?").param(utc(readBefore)).update();
    }

    private Row row(ResultSet rs, int n) throws SQLException {
        ItemLabel item = new ItemLabel(rs.getLong("item_id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"));
        Map<String, Object> detail = json.readValue(rs.getString("detail"), DETAIL);
        String child = rs.getString("child_code");
        String line = rs.getString("comment_line");
        if (child != null || line != null) {
            detail = new HashMap<>(detail);
            if (child != null) detail.put("childCode", child);
            if (line != null) detail.put("line", line);
        }
        return new Row(rs.getLong("id"), NoteKind.valueOf(rs.getString("kind")), item, rs.getLong("actor_id"), rs.getString("display_name"),
                rs.getInt("count"), detail, rs.getObject("updated_at", OffsetDateTime.class).toInstant(), rs.getBoolean("read"),
                Summary.parse(rs.getString("summary")));
    }

    private static OffsetDateTime utc(Instant at) {
        return at.atOffset(ZoneOffset.UTC);
    }

    /** Where a page ends: the (updated_at, id) of its last row. */
    record Cursor(Instant at, long id) {

        String text() {
            return at.getEpochSecond() + "." + at.getNano() + "." + id;
        }

        /** Empty for text that is not a cursor. */
        static Optional<Cursor> parse(String text) {
            String[] p = text.split("\\.");
            if (p.length != 3) return Optional.empty();
            try {
                return Optional.of(new Cursor(Instant.ofEpochSecond(Long.parseLong(p[0]), Long.parseLong(p[1])), Long.parseLong(p[2])));
            } catch (RuntimeException e) {
                return Optional.empty();
            }
        }
    }
}
