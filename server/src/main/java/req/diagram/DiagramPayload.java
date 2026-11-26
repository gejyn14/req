package req.diagram;

import java.util.List;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.link.LinkView;

/**
 * A diagram as it opens: its nodes (hidden ones too, so a 업무 view keeps them off), the live items it shows in list order,
 * their live children (속성 or 컬럼) by parent in list order, and the ERD_REL and MAPS links touching those items with
 * the labels of their ends.
 */
public record DiagramPayload(Diagram diagram, List<NodeView> nodes, List<ItemDto> items, List<ItemDto> children, List<LinkView> links,
        List<ItemLabel> ends) {}
