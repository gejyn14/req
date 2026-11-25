package req.baseline;

import java.util.List;
import req.baseline.BaselineLabels.FrozenNames;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.link.LinkView;

/**
 * One item type's list as of a baseline, in list order: its items, the links touching them, the codes its ITEM_REF cells
 * and children's parents point to, and the frozen names to draw it with.
 */
public record BaselineList(BaselineView baseline, List<ItemDto> items, List<LinkView> links, List<ItemLabel> refs, FrozenNames names) {}
