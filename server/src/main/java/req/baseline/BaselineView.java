package req.baseline;

import java.time.Instant;

/** One 기준선 as lists show it: its name and 단계, who took it and when, and how much it holds. */
public record BaselineView(long id, String name, Stage stage, UserRef createdBy, Instant createdAt, int itemCount, int linkCount,
        int documentCount) {

    public record UserRef(long id, String name) {}

    /** The 단계 the baseline stands for ({@link BaselineStage}). */
    public record Stage(long id, String name) {}
}
