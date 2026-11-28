package req.flow;

import java.time.Instant;
import java.util.List;
import req.impact.ImpactView;

/**
 * What one item asks of the user now: its status, its workflow actions (none for the types without a workflow), for a
 * BA 요구사항 its latest confirmation round, and for any item its open 영향확인 flags. The client shows it as it comes; it
 * holds no copy of the rules. {@code progress}: for a 현업 요구사항, where it has got to and who has it; else null.
 * {@code origins}: for a BA 요구사항 whose latest round asks the user, the live 현업 요구사항 it refines, to read beside it.
 * {@code build}: for a BA 요구사항 or IT 요건, its 구현 진행 ({@link BuildReader}); else null.
 */
public record FlowView(long itemId, String status, List<ActionView> actions, RoundView round, ImpactView impact, Progress progress,
        List<Origin> origins, Ask ask, List<String> changed, BuildReader.Build build) {

    /**
     * What 확인요청 would do when the user may take it: whom it asks unless the user chooses others. {@code changed} (on the
     * view): the parts changed since round 1, by label, for the one asking from round 2 on and for the ones asked.
     */
    public record Ask(List<UserRef> recipients) {}

    /** A 현업 요구사항 as its writer wrote it: {@code content} is its 요구 내용 as stored. */
    public record Origin(long id, String code, String name, Object content) {}

    /** Who rejected, when, and the reason as they wrote it. */
    public record Rejection(UserRef by, Instant at, String reason) {}

    /** {@code refusal}: why the action cannot be taken now, or null when it can. */
    public record ActionView(Action action, String label, boolean needsText, String refusal) {}

    /** {@code reason}: REQUEST or CONTENT_CHANGED. {@code note}: what the BA asked the recipients to look at; null without one. */
    public record RoundView(long id, int seq, UserRef requestedBy, Instant requestedAt, String reason, String reasonLabel, boolean open,
            String outcomeLabel, List<RecipientView> recipients, String note) {}

    /**
     * {@code answer}: null while waiting, CONFIRMED or REVISION. {@code active}: false once the user was deactivated (O5).
     * {@code left}: why they no longer count ("비활성", or their role that only reads, as "조회 역할"); null while they do.
     */
    public record RecipientView(UserRef user, String answer, String answerLabel, Instant answeredAt, boolean active, String left) {}

    public record UserRef(long id, String name) {}
}
