package req.item;

import req.meta.ItemType;

/** What a reference to an item shows: its code and name (ITEM_REF cells, link targets, a child's parent). */
public record ItemLabel(long id, ItemType type, String code, String name) {}
