package req.item;

import java.util.Map;
import req.meta.ItemType;

/**
 * A row to create. {@code values} is keyed by field address (see {@link FieldEdit}). {@code afterId == null} appends at
 * the end of the list; creates sharing an {@code afterId} land after it in batch order.
 */
public record NewItem(ItemType type, Long parentId, Long afterId, Map<String, Object> values) {

    public NewItem {
        values = values == null ? Map.of() : values;
    }
}
