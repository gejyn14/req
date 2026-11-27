package req.baseline;

import java.util.List;
import req.baseline.BaselineLabels.FrozenNames;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.link.LinkView;

/**
 * One item type's list as of a baseline, in list order: its items, the links touching them and the label of every item at
 * their ends (each once), the ends of an 업무 the baseline left out ({@code outside}), the codes its ITEM_REF cells and
 * children's parents point to, and the frozen names to draw it with.
 */
public record BaselineList(BaselineView baseline, List<ItemDto> items, List<LinkView> links, List<ItemLabel> ends, List<Outside> outside,
        List<ItemLabel> refs, FrozenNames names) {

    /** A link end the baseline holds only by its label then; {@code live} when the item is live now, to open. */
    public record Outside(long id, boolean live) {}
}
