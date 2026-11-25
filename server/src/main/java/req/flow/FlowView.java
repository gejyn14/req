package req.flow;

import java.time.Instant;
import java.util.List;
import req.impact.ImpactView;

/**
 * What one item asks of the user now: its status, its workflow actions (none for the types without a workflow), for a
 * BA 요구사항 its latest confirmation round, and for any item its open 영향확인 flags. The client shows it as it comes; it
 * holds no copy of the rules.
 */
public record FlowView(long itemId, String status, List<ActionView> actions, RoundView round, ImpactView impact) {

    /** {@code refusal}: why the action cannot be taken now, or null when it can. */
    public record ActionView(Action action, String label, boolean needsText, String refusal) {}

    public record RoundView(long id, int seq, UserRef requestedBy, Instant requestedAt, String reasonLabel, boolean open,
            String outcomeLabel, List<RecipientView> recipients) {}

    /** {@code answer}: null while waiting, CONFIRMED or REVISION. {@code active}: false once the user was deactivated (O5). */
    public record RecipientView(UserRef user, String answer, String answerLabel, Instant answeredAt, boolean active) {}

    public record UserRef(long id, String name) {}
}
