package req.link;

import java.util.List;
import java.util.Map;
import req.meta.LinkType;

/** One item reached by the walk, through the link type {@code via}. */
public record TraceNode(ItemRef item, LinkType via, Map<String, Object> attrs, List<TraceNode> children) {}
