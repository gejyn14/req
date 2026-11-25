package req.link;

import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import req.meta.LinkType;

/** One typed link between two items, by their ids; the ends' codes and names travel beside it ({@link LinkSet}). */
public record LinkView(long id, LinkType type, long fromId, long toId, Map<String, Object> attrs) {

    /** The ids of the links' ends, each once, in the order the links name them. */
    public static Set<Long> ends(Collection<LinkView> links) {
        Set<Long> ids = new LinkedHashSet<>();
        for (LinkView l : links) {
            ids.add(l.fromId());
            ids.add(l.toId());
        }
        return ids;
    }
}
