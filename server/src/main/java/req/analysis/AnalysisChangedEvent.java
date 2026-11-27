package req.analysis;

import java.util.List;
import java.util.Map;
import req.meta.ItemType;

/**
 * Items whose 현행 분석 marks changed, after the change committed: each one's mark now, which replaces what a list had.
 * {@code unreviewed}: AI 작성 · 검토 전; {@code proposals}: by field address, the values a BA may apply or dismiss.
 */
public record AnalysisChangedEvent(long projectId, List<Mark> marks) {

    public record Mark(long itemId, ItemType type, Long parentId, boolean unreviewed, Map<String, Object> proposals) {}
}
