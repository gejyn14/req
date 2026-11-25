package req.link;

import java.util.List;
import java.util.Map;
import req.meta.LinkType;

/** What 개발 명세 (req.spec) reaches from one item: {@link TraceService#reach}. */
public record Reach(ItemRef root, List<Hop> hops) {

    /**
     * One link met: {@code anchorId} is the end already reached (the root, one of its children, or a requirement above),
     * {@code item} the other end. {@code up}: the link leads from {@code item} to the anchor; false for a lateral link.
     */
    public record Hop(long anchorId, ItemRef item, LinkType via, boolean up, Map<String, Object> attrs) {}
}
