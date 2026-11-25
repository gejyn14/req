package req.feedback;

import java.time.Instant;
import req.auth.Role;

/** One 의견 as the admin list shows it: who sent it from where, and who marked it done. */
public record FeedbackView(long id, Long projectId, Instant at, String login, String displayName, Role role, String page,
        String buildId, String body, Status status, String doneBy, Instant doneAt) {

    public enum Status { NEW, DONE }
}
