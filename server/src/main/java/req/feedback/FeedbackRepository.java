package req.feedback;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.auth.Role;
import req.feedback.FeedbackView.Status;

/** SQL of feedback. */
@Repository
class FeedbackRepository {

    private static final String SELECT = """
            select f.id, f.project_id, f.at, u.login, u.display_name, u.role, f.page, f.build_id, f.body, f.status,
                   d.display_name as done_by, f.done_at, f.purpose, f.variant
            from feedback f join app_user u on u.id = f.user_id left join app_user d on d.id = f.done_by""";

    private final JdbcClient jdbc;

    FeedbackRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** A {@code projectId} that names no project is left out rather than refused: the 의견 matters more than its project. */
    long insert(long userId, Long projectId, String page, String buildId, String body, String purpose, String variant, Instant at) {
        return jdbc.sql("""
                insert into feedback (project_id, user_id, at, page, build_id, body, purpose, variant)
                values ((select id from project where id = ?), ?, ?, ?, ?, ?, ?, ?) returning id""")
                .param(projectId).param(userId).param(at.atOffset(ZoneOffset.UTC)).param(page).param(buildId).param(body).param(purpose)
                .param(variant).query(Long.class).single();
    }

    /** Newest first; every status when {@code status} is null, every variant when {@code variant} is. */
    List<FeedbackView> list(Status status, String variant) {
        return jdbc.sql(SELECT + " where (?::text is null or f.status = ?) and (?::text is null or f.variant = ?) order by f.id desc")
                .param(status == null ? null : status.name()).param(status == null ? null : status.name()).param(variant).param(variant)
                .query(FeedbackRepository::view).list();
    }

    Optional<FeedbackView> find(long id) {
        return jdbc.sql(SELECT + " where f.id = ?").param(id).query(FeedbackRepository::view).optional();
    }

    /** A 의견 already done keeps who marked it and when. */
    void markDone(long id, long userId, Instant at) {
        jdbc.sql("update feedback set status = 'DONE', done_by = ?, done_at = ? where id = ? and status = 'NEW'")
                .param(userId).param(at.atOffset(ZoneOffset.UTC)).param(id).update();
    }

    private static FeedbackView view(ResultSet rs, int n) throws SQLException {
        OffsetDateTime doneAt = rs.getObject("done_at", OffsetDateTime.class);
        return new FeedbackView(rs.getLong("id"), rs.getObject("project_id", Long.class), rs.getObject("at", OffsetDateTime.class).toInstant(),
                rs.getString("login"), rs.getString("display_name"), Role.valueOf(rs.getString("role")), rs.getString("page"),
                rs.getString("build_id"), rs.getString("body"), Status.valueOf(rs.getString("status")), rs.getString("done_by"),
                doneAt == null ? null : doneAt.toInstant(), rs.getString("purpose"), rs.getString("variant"));
    }
}
