package req.baseline;

import java.util.List;
import java.util.Map;
import req.baseline.ListChanges.Mark;
import req.item.ItemDto;
import req.item.ItemLabel;

/**
 * The live items a page shows against a 기준선 (the 개발 명세's): {@code items} holds each one added, changed or 기준선 밖
 * since, by id (one the same is left out), and {@code gone} each shown parent's child rows the baseline kept that are not
 * live now, in list order.
 */
public record ShownChanges(BaselineView baseline, Map<Long, Shown> items, Map<Long, List<ItemLabel>> gone) {

    /**
     * {@code mark}: ADDED, CHANGED or OUTSIDE (an 업무 the baseline left out). {@code cells}: the cell addresses whose values
     * differ (as BaselineDiff#changed); {@code before}: the item as kept, for a CHANGED one; {@code document}: its document's
     * text or drawing changed, or it gained or lost one.
     */
    public record Shown(Mark mark, List<String> cells, ItemDto before, boolean document) {}
}
