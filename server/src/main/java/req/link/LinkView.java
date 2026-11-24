package req.link;

import java.util.Map;
import req.meta.LinkType;

/** One typed link between two items. Behaviour arrives with Task 6. */
public record LinkView(long id, LinkType type, ItemRef from, ItemRef to, Map<String, Object> attrs) {}
