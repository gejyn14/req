package req.impact;

import java.util.List;
import req.meta.ItemType;

/**
 * Published after the commit that flagged items or cleared one's flags: the open flags of each now, for the lists that
 * hold it. {@code parentId} keys a child's list under its parent.
 */
public record ImpactChangedEvent(long projectId, List<ItemCount> counts) {

    public record ItemCount(long itemId, ItemType type, Long parentId, int count) {}
}
