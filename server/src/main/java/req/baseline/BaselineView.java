package req.baseline;

import java.time.Instant;

/** One 기준선 as lists show it: its name, who took it and when, and how much it holds. */
public record BaselineView(long id, String name, UserRef createdBy, Instant createdAt, int itemCount, int linkCount) {

    public record UserRef(long id, String name) {}
}
