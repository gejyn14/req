package req.baseline;

import java.time.Instant;
import java.util.List;

/**
 * Published inside the transaction that took the 기준선, before it commits: a listener reads the same snapshot.
 * {@code bizIds}: the 업무 it keeps, null for every 업무.
 */
public record BaselineCreatedEvent(long projectId, long baselineId, Instant at, List<Long> bizIds) {}
