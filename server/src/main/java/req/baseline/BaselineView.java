package req.baseline;

import java.time.Instant;
import java.util.List;

/**
 * One 기준선 as lists show it: its name and 단계, the 업무 it covers ({@code biz}, by the names they had then; null: every
 * 업무), who took it and when, and how much it holds.
 */
public record BaselineView(long id, String name, Stage stage, List<BizRef> biz, UserRef createdBy, Instant createdAt, int itemCount, int linkCount,
        int documentCount) {

    public record UserRef(long id, String name) {}

    /** The 단계 the baseline stands for ({@link BaselineStage}). */
    public record Stage(long id, String name) {}

    public record BizRef(long id, String name) {}

    /** Whether it kept the items of this 업무: every 업무's when it covers all, none of those with no 업무 otherwise. */
    public boolean covers(Long bizId) {
        return biz == null || bizId != null && biz.stream().anyMatch(b -> b.id() == bizId);
    }
}
