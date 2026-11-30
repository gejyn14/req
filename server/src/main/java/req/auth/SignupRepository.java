package req.auth;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/** SQL for signup_request: the 회원 가입 requests waiting for a decision (V59). */
@Repository
public class SignupRepository {

    public record Row(long id, String login, String displayName, String department, String passwordHash, Role role,
            Instant createdAt) {}

    public enum Outcome { SENT, FULL, TAKEN }

    private static final String COLUMNS = "id, login, display_name, department, password_hash, role, created_at";

    private final JdbcClient jdbc;

    public SignupRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    private static Row map(java.sql.ResultSet rs, int n) throws java.sql.SQLException {
        return new Row(rs.getLong("id"), rs.getString("login"), rs.getString("display_name"), rs.getString("department"),
                rs.getString("password_hash"), Role.valueOf(rs.getString("role")),
                rs.getObject("created_at", OffsetDateTime.class).toInstant());
    }

    public int count() {
        return jdbc.sql("select count(*)::int from signup_request").query(Integer.class).single();
    }

    /** A login an account or a request already holds. */
    public boolean taken(String login) {
        return jdbc.sql("""
                select exists (select 1 from app_user where login = :l) or exists (select 1 from signup_request where login = :l)""")
                .param("l", login).query(Boolean.class).single();
    }

    /** The password hash of the request that holds the login, if one does. */
    public Optional<String> pendingHash(String login) {
        return jdbc.sql("select password_hash from signup_request where login = ?").param(login).query(String.class).optional();
    }

    /**
     * Adds the request unless {@code max} are waiting or the login is taken. The lock makes the count and the insert one
     * step for every sender, so a crowd cannot pass the cap together.
     */
    @Transactional
    public Outcome insert(String login, String displayName, String department, String passwordHash, Role role, Instant at,
            int max) {
        jdbc.sql("select pg_advisory_xact_lock(hashtextextended('signup_request', 0))").query((rs, n) -> 1).list();
        if (count() >= max) return Outcome.FULL;
        if (taken(login)) return Outcome.TAKEN;
        jdbc.sql("""
                insert into signup_request (login, display_name, department, password_hash, role, created_at)
                values (?, ?, ?, ?, ?, ?)""")
                .param(login).param(displayName).param(department).param(passwordHash).param(role.name())
                .param(OffsetDateTime.ofInstant(at, ZoneOffset.UTC)).update();
        return Outcome.SENT;
    }

    /** Oldest first. */
    public List<Row> list() {
        return jdbc.sql("select " + COLUMNS + " from signup_request order by created_at, id").query(SignupRepository::map).list();
    }

    public Optional<Row> find(long id) {
        return jdbc.sql("select " + COLUMNS + " from signup_request where id = ?").param(id).query(SignupRepository::map).optional();
    }

    /** Removes the request and returns it; empty when another decision took it first. */
    public Optional<Row> delete(long id) {
        return jdbc.sql("delete from signup_request where id = ? returning " + COLUMNS).param(id).query(SignupRepository::map)
                .optional();
    }
}
