package req.link;

import java.util.List;
import java.util.Map;
import req.meta.LinkType;

/**
 * One item reached by the walk, through the link type {@code via}. {@code seen}: the item already shows elsewhere in
 * this direction (first reached by another path, or an ancestor on this one), so it is a leaf here and never expanded
 * again; the link itself is real and stays visible.
 */
public record TraceNode(ItemRef item, LinkType via, Map<String, Object> attrs, List<TraceNode> children, boolean seen) {}
