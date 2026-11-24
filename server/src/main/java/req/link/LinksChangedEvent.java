package req.link;

import java.util.List;

/**
 * Published after the changing transaction commits (from {@code TransactionSynchronization.afterCommit}), so a plain
 * {@code @EventListener} only ever sees committed data. A changed attribute set arrives in {@code added}.
 */
public record LinksChangedEvent(long projectId, List<LinkView> added, List<LinkView> removed) {}
