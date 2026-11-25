package req.change;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectReader;
import tools.jackson.databind.ObjectWriter;
import tools.jackson.databind.json.JsonMapper;

/** SQL for change_queue. The JSON of {@link Change} is read and written only here. */
@Repository
class ChangeQueueRepository {

    /** One row to write: a lane and its changes. */
    record Row(Lane lane, List<Change> changes) {}

    /** A row as taken from the queue, its changes still JSON: a row that cannot be read is still known by its id. */
    record Taken(long id, long projectId, Cause cause, String changes) {}

    private static final String TAKEN_COLS = "q.id, q.project_id, q.actor_id, q.origin, q.at, q.changes::text as changes";

    private final JdbcClient jdbc;
    private final ObjectWriter writer;
    private final ObjectReader reader;

    ChangeQueueRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        TypeReference<List<Change>> type = new TypeReference<>() {};
        this.writer = json.writerFor(type);
        this.reader = json.readerFor(type);
    }

    private static OffsetDateTime utc(Instant t) {
        return t.atOffset(ZoneOffset.UTC);
    }

    /** The rows in one statement, due from {@code notBefore}. */
    void insert(long projectId, Cause cause, Instant notBefore, List<Row> rows) {
        String[] lanes = new String[rows.size()];
        String[] changes = new String[rows.size()];
        for (int i = 0; i < rows.size(); i++) {
            lanes[i] = rows.get(i).lane().name();
            changes[i] = writer.writeValueAsString(rows.get(i).changes());
        }
        jdbc.sql("""
                insert into change_queue (lane, project_id, actor_id, origin, at, not_before, changes)
                select t.lane, ?, ?, ?, ?, ?, t.changes::jsonb
                from unnest(?::text[], ?::text[]) with ordinality as t(lane, changes, ord)
                order by t.ord""")
                .param(projectId).param(cause.actorId()).param(cause.origin().name()).param(utc(cause.at())).param(utc(notBefore))
                .param(lanes).param(changes).update();
    }

    /** Deletes and returns up to {@code max} of the lane's rows due at {@code now}, oldest id first, skipping rows another pass holds. */
    List<Taken> take(Lane lane, int max, Instant now) {
        return jdbc.sql("delete from change_queue q where q.id in (select id from change_queue where lane = ? and not_before <= ? "
                        + "order by id limit ? for update skip locked) returning " + TAKEN_COLS)
                .param(lane.name()).param(utc(now)).param(max).query(this::taken).list().stream()
                .sorted(Comparator.comparingLong(Taken::id)).toList();
    }

    /** Deletes and returns the row unless it is gone or another pass holds it. */
    List<Taken> take(long id) {
        return jdbc.sql("delete from change_queue q where q.id in (select id from change_queue where id = ? for update skip locked) returning "
                + TAKEN_COLS).param(id).query(this::taken).list();
    }

    Queued queued(Taken t) {
        return new Queued(t.id(), t.projectId(), t.cause(), reader.readValue(t.changes()));
    }

    /** The rows come due again at {@code until}; their attempts are unchanged. */
    void postpone(Collection<Long> ids, Instant until) {
        jdbc.sql("update change_queue set not_before = ? where id = any(?)").param(utc(until)).param(ids.toArray(Long[]::new)).update();
    }

    /**
     * One more failed attempt: the row comes due again 2^attempts seconds after {@code now}, or never once it has failed
     * {@code maxAttempts} times. Whether it is parked now.
     */
    boolean failed(long id, String error, Instant now, int maxAttempts) {
        return jdbc.sql("""
                        update change_queue set attempts = attempts + 1, last_error = ?,
                          not_before = case when attempts + 1 >= ? then 'infinity'::timestamptz
                                            else ?::timestamptz + make_interval(secs => power(2, attempts + 1)) end
                        where id = ? returning not_before = 'infinity'::timestamptz""")
                .param(error).param(maxAttempts).param(utc(now)).param(id).query(Boolean.class).optional().orElse(false);
    }

    /** Until the transaction ends, a wait for any one lock longer than this fails with 55P03 (lock_not_available). */
    void lockTimeout(Duration wait) {
        jdbc.sql("select set_config('lock_timeout', ?, true)").param(Math.max(1, wait.toMillis()) + "ms").query(String.class).single();
    }

    private Taken taken(ResultSet rs, int n) throws SQLException {
        Cause cause = new Cause(rs.getLong("actor_id"), Origin.valueOf(rs.getString("origin")),
                rs.getObject("at", OffsetDateTime.class).toInstant());
        return new Taken(rs.getLong("id"), rs.getLong("project_id"), cause, rs.getString("changes"));
    }
}
