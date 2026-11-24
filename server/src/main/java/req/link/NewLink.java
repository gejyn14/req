package req.link;

import java.util.Map;
import req.meta.LinkType;

/** Request body of POST /api/links. */
record NewLink(LinkType type, long fromId, long toId, Map<String, Object> attrs) {}
