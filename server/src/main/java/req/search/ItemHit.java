package req.search;

import req.link.ItemRef;

/** An item that matched; {@code parentCode} is the owning item's code for a child type (otherwise null); {@code snippet} is plain text. */
public record ItemHit(ItemRef item, String parentCode, String snippet) {}
