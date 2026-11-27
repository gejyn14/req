package req.baseline;

import java.util.List;
import req.baseline.BaselineLabels.FrozenNames;
import req.baseline.ListChanges.Mark;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.meta.LinkType;
import req.template.ResolvedTemplate;

/**
 * One item now against a baseline (기준선 비교). {@code before}: the copy, null when the item was added since (OUTSIDE when
 * it is of an 업무 the baseline did not cover);
 * {@code after}: the live item, null when it was deleted since. {@code changed}: the cell addresses whose values differ,
 * a rich text compared by its text. {@code template}, {@code names} and {@code refs} draw {@code before}: the frozen
 * template as the item's 업무 saw it, the frozen names, and the frozen codes its ITEM_REF cells and parent point to.
 * {@code document}: its document between the two, null when neither holds one. {@code children}: its child rows added,
 * removed or changed since, drawn with {@code childTemplate} (the child type's frozen template, null for a type without
 * children); {@code links}: the links it gained or lost since. Any of these alone makes it CHANGED; an item added or
 * removed since has none.
 */
public record BaselineDiff(BaselineView baseline, DiffState state, ItemDto before, ItemDto after, List<String> changed,
        ResolvedTemplate template, FrozenNames names, List<ItemLabel> refs, DocumentDiff document, ResolvedTemplate childTemplate,
        List<ChildChange> children, List<LinkChange> links) {

    /** A child row between the two points: {@code before} null when added since, {@code after} null when removed or moved out. */
    public record ChildChange(long id, Mark change, ItemDto before, ItemDto after, List<String> cells) {}

    /**
     * A link one point holds and the other not: {@code outgoing} when the item is its from end; {@code other} as that
     * point names it; {@code outside} when the other end is of an 업무 the baseline left out; {@code live} when it is live now.
     */
    public record LinkChange(long id, Mark change, LinkType type, boolean outgoing, ItemLabel other, boolean outside, boolean live) {}

    /** The one string set the client switches on; pinned by BaselineDiffContractTest and web/src/baseline/diffStates.json. */
    public enum DiffState { SAME, CHANGED, ADDED_SINCE, REMOVED_SINCE, OUTSIDE }
}
