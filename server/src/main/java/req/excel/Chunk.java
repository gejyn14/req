package req.excel;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import req.meta.LinkType;

/** Everything the columns need for one id chunk, loaded in a handful of queries; dropped after the chunk is written. */
final class Chunk {

    /** One link end next to an item: the other end's code. */
    record End(LinkType type, boolean outgoing, String code) {}

    final Map<Long, ItemData> items = new HashMap<>();
    final Map<Long, String> userNames = new HashMap<>();
    final Map<Long, String> itemCodes = new HashMap<>();
    final Map<Long, List<End>> ends = new HashMap<>();
    final Map<Long, Integer> reqItemLinks = new HashMap<>();
    final Map<Long, Integer> openThreads = new HashMap<>();
    final Map<Long, List<String>> files = new HashMap<>();
    final Map<Long, List<String>> impactSources = new HashMap<>();
    final Set<Long> unreviewed = new HashSet<>();
    final Map<Long, Integer> proposals = new HashMap<>();

    String userName(long id) {
        return userNames.get(id);
    }

    String itemCode(long id) {
        return itemCodes.get(id);
    }

    int reqItemLinks(long itemId) {
        return reqItemLinks.getOrDefault(itemId, 0);
    }

    int openThreads(long itemId) {
        return openThreads.getOrDefault(itemId, 0);
    }

    boolean unreviewed(long itemId) {
        return unreviewed.contains(itemId);
    }

    int proposals(long itemId) {
        return proposals.getOrDefault(itemId, 0);
    }

    List<String> impactSources(long itemId) {
        return impactSources.getOrDefault(itemId, List.of());
    }

    List<String> files(long itemId) {
        return files.getOrDefault(itemId, List.of());
    }

    /** The codes at the other ends, in link order; {@code outgoing} null = both directions. */
    List<String> linked(long itemId, LinkType type, Boolean outgoing) {
        List<String> out = new ArrayList<>();
        for (End e : ends.getOrDefault(itemId, List.of())) {
            if (e.type() == type && (outgoing == null || e.outgoing() == outgoing)) out.add(e.code());
        }
        return out;
    }
}
