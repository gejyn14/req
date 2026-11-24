package req.item;

import java.util.List;
import java.util.Map;
import req.link.LinkView;

/** One list as the grid loads it. Links, comment counts and attachment counts arrive with Tasks 6, 12 and 13. */
public record ListPayload(int templateVersion, List<ItemDto> items, List<LinkView> links, Map<Long, Map<String, Integer>> commentCounts,
        Map<Long, Integer> attachmentCounts) {}
