package req.item;

import java.util.List;
import java.util.Map;
import req.link.LinkView;

/**
 * One list as the grid loads it. {@code commentCounts}: open threads by item id, then field address ({@code _row} for row
 * threads). Attachment counts arrive with Task 13.
 */
public record ListPayload(int templateVersion, List<ItemDto> items, List<LinkView> links, Map<Long, Map<String, Integer>> commentCounts,
        Map<Long, Integer> attachmentCounts) {}
