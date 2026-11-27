package req.baseline;

import java.time.Instant;

/** Published inside the transaction that took the 기준선, before it commits: a listener reads the same snapshot. */
public record BaselineCreatedEvent(long projectId, long baselineId, Instant at) {}
