package req.item;

import req.analysis.AnalysisService;
import java.util.List;
import java.util.Map;
import req.link.LinkView;

/**
 * One list as the grid loads it. {@code links}: those with an end in the list, both ends live; {@code ends}: the label of
 * every item at their ends, each once. {@code commentCounts}: open threads by item id, then field address ({@code _row}
 * for row threads). {@code attachmentCounts}: the item's own attachments not removed, by item id. {@code impactCounts}:
 * the item's open 영향확인 flags, by item id. Items without any are left out of each. {@code analysis}: the 현행 분석 marks
 * (the items AI 작성 · 검토 전, and proposals by item id then field address).
 */
public record ListPayload(int templateVersion, List<ItemDto> items, List<LinkView> links, List<ItemLabel> ends,
        Map<Long, Map<String, Integer>> commentCounts, Map<Long, Integer> attachmentCounts, Map<Long, Integer> impactCounts,
        AnalysisService.ListMarks analysis) {}
