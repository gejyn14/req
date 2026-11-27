package req.baseline;

import java.util.List;
import req.baseline.BaselineLabels.FrozenNames;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.template.ResolvedTemplate;

/**
 * One item now against a baseline (기준선 비교). {@code before}: the copy, null when the item was added since;
 * {@code after}: the live item, null when it was deleted since. {@code changed}: the cell addresses whose values differ,
 * a rich text compared by its text. {@code template}, {@code names} and {@code refs} draw {@code before}: the frozen
 * template as the item's 업무 saw it, the frozen names, and the frozen codes its ITEM_REF cells and parent point to.
 * {@code document}: its document between the two, null when neither holds one; a changed document alone makes it CHANGED.
 */
public record BaselineDiff(BaselineView baseline, DiffState state, ItemDto before, ItemDto after, List<String> changed,
        ResolvedTemplate template, FrozenNames names, List<ItemLabel> refs, DocumentDiff document) {

    /** The one string set the client switches on; pinned by BaselineDiffContractTest and web/src/baseline/diffStates.json. */
    public enum DiffState { SAME, CHANGED, ADDED_SINCE, REMOVED_SINCE }
}
