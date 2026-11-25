package req.item;

import java.time.Instant;
import java.util.UUID;

/**
 * One recorded change. {@code op} is CREATE, UPDATE, DELETE, RESTORE, MOVE or EVENT; {@code field} is the field address
 * of an UPDATE, or for an EVENT what happened ({@link HistoryEvent.Kind}), and null otherwise. A MOVE carries the old and
 * new sort keys as its values. {@code cause} says why: a 흐름 action (SUBMIT, CONFIRM, ...) or {@code AUTO:<rule>}; null
 * for a person's own edit.
 */
public record HistoryEntry(long id, long itemId, UUID batchId, long changedBy, String changedByName, Instant changedAt, String op,
        String field, Object oldValue, Object newValue, String cause) {}
