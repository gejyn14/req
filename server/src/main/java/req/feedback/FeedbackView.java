package req.feedback;

import java.time.Instant;
import req.auth.Role;

/**
 * One 의견 as the admin list shows it: who sent it from where, and who marked it done. {@code purpose}: what they came in
 * to do, if they said; {@code variant}: the screens they had (A or B), null for one sent before the A/B test.
 */
public record FeedbackView(long id, Long projectId, Instant at, String login, String displayName, Role role, String page,
        String buildId, String body, Status status, String doneBy, Instant doneAt, String purpose, String variant) {

    public enum Status { NEW, DONE }
}
