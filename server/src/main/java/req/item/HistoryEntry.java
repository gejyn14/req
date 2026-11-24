package req.item;

import java.time.Instant;
import java.util.UUID;

/**
 * One recorded change. {@code op} is CREATE, UPDATE, DELETE, RESTORE or MOVE; {@code field} is the field address of an
 * UPDATE (null otherwise). A MOVE carries the old and new sort keys as its values.
 */
public record HistoryEntry(long id, long itemId, UUID batchId, long changedBy, String changedByName, Instant changedAt, String op,
        String field, Object oldValue, Object newValue) {}
