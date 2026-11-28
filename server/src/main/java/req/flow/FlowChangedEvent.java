package req.flow;

import java.util.List;
import req.meta.ItemType;

/**
 * Published after the commit that opened, answered, reset or closed a round of the item, or moved its status: answers
 * change no item column, so no {@code items} broadcast tells the drawers. {@code parentId} is null for the two workflow
 * types. {@code origins}: the live 현업 요구사항 the item refines, whose 진행 줄 counts it.
 */
public record FlowChangedEvent(long projectId, ItemType type, Long parentId, long itemId, List<Long> origins) {

    public FlowChangedEvent {
        origins = List.copyOf(origins);
    }
}
