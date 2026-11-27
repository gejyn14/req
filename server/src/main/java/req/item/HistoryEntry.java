package req.item;

import java.time.Instant;
import java.util.UUID;

/**
 * One recorded change. {@code op} is CREATE, UPDATE, DELETE, RESTORE, MOVE or EVENT; {@code field} is the field address
 * of an UPDATE, or for an EVENT what happened ({@link HistoryEvent.Kind}), and null otherwise. A MOVE carries the old and
 * new sort keys as its values. {@code cause} says why: a 흐름 action (SUBMIT, CONFIRM, ...) or {@code AUTO:<rule>}; null
 * for a person's own edit. {@code edits}: the item's versions the row stands for, one, or more when one person's edits of
 * the field within BatchRun.EDIT_WINDOW folded into it (or into a row that then went, its value back where it began).
 */
public record HistoryEntry(long id, long itemId, UUID batchId, long changedBy, String changedByName, Instant changedAt, String op,
        String field, Object oldValue, Object newValue, String cause, int edits) {}
