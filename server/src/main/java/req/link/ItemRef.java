package req.link;

import req.meta.ItemType;

/** A short reference to an item, for link ends and trace nodes. */
public record ItemRef(long id, ItemType type, String code, String name, String origin, String status, Long bizId) {}
