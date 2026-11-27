package req.flow;

import java.time.Instant;
import java.util.List;

/**
 * Where one 현업 요구사항 has got to, as its writer follows it (F14): the facts its 진행 줄 is told from. {@code status}:
 * its status ("" read as 작성중); {@code submittedAt}: its last 제출; {@code statusAt}: when it reached its status;
 * {@code analyst}: its 담당 BA ({@link ProgressReader#analyst}); {@code ba}: the live BA 요구사항 refining it, by status;
 * {@code rejection}: at 반려, the last one with its reason; {@code changedAt}: the newest change of it or of those BA
 * 요구사항, which orders the home. An instant the history does not hold (an item imported at its status) is null.
 */
public record Progress(long itemId, String status, Instant submittedAt, Instant statusAt, Analyst analyst, List<BaCount> ba,
        FlowView.Rejection rejection, Instant changedAt) {

    /** {@code since}: when they started its 분석; null when they are its 담당 BA by another rule. */
    public record Analyst(FlowView.UserRef user, Instant since) {}

    public record BaCount(String status, int count) {}
}
