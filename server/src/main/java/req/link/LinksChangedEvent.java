package req.link;

import java.util.List;
import req.item.ItemLabel;

/**
 * Published after the changing transaction commits (from {@code TransactionSynchronization.afterCommit}), so a plain
 * {@code @EventListener} only ever sees committed data. A changed attribute set arrives in {@code added}. {@code ends}:
 * the label of every end of the added and the removed links.
 */
public record LinksChangedEvent(long projectId, List<LinkView> added, List<LinkView> removed, List<ItemLabel> ends) {}
