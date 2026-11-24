package req.item;

/**
 * Published after the batch's transaction commits (from {@code TransactionSynchronization.afterCommit}), so a plain
 * {@code @EventListener} only ever sees committed data. Listeners run on the committing thread; one that writes to the
 * database must start its own transaction (REQUIRES_NEW). Not published when the batch changed nothing.
 */
public record ItemsChangedEvent(long projectId, long userId, BatchResult result) {}
