package req.link;

import java.util.List;
import req.item.ItemLabel;

/**
 * Links and the label of every item at their ends, each item once. A list's links name the same items over and over: the
 * 프로그램 list of a 50,000-item project has 133,277 links between 18,362 items.
 */
public record LinkSet(List<LinkView> links, List<ItemLabel> ends) {}
