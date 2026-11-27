package req.spec;

import java.util.List;
import java.util.Map;
import java.util.Set;
import req.baseline.ShownChanges;
import req.impact.ImpactView;
import req.item.ItemDto;
import req.meta.ItemType;
import req.meta.LinkType;
import req.template.ResolvedTemplate;

/**
 * 개발 명세 of one item (GET /api/items/{id}/spec): the item, the requirements above it and what it is built with, read
 * in one snapshot. {@code sections} come in page order: every ABOVE section, then BELOW, then USED_BY, each part by item
 * type. {@code templates} label the fields of the root, of every ABOVE and BELOW item and of their children. The state
 * maps are keyed by item id and leave out the items without any: open 영향확인 reasons (newest first), open comment
 * threads, the same by where each thread is ({@code openThreads}: a field's key, {@code _row} for the item, {@code _doc}
 * for its document's text), and {@code reqLinked}, the items a live BA 요구사항 or IT 요건 links to (a 현행 one shows
 * 변경). {@code documents}: the
 * readable copy ({doc, text}, and a 화면's {drawing}) of each item's co-edited document, for the items that have one.
 * {@code baseline}: what of the page changed since the 기준선 asked for (F1), null when none was.
 */
public record DevSpec(SpecItem root, List<Section> sections, List<Template> templates, Map<Long, List<ImpactView.Reason>> impact,
        Map<Long, Integer> openComments, Map<Long, Map<String, Integer>> openThreads, Set<Long> reqLinked,
        Map<Long, Map<String, Object>> documents, ShownChanges baseline) {

    /**
     * Where a linked item sits. ABOVE: a requirement the root realizes or a 프로세스명세서 that describes it, and the
     * requirements above those. USED_BY: an
     * item that uses the root (a 화면 or 프로그램 calling it), listed without its fields. BELOW: the rest, in full.
     */
    public enum Part { ABOVE, BELOW, USED_BY }

    /** The items of one type in one part, by code. */
    public record Section(Part part, ItemType type, List<SpecItem> items) {}

    /** An item, the links that reached it (none for the root), and its live children in order (none in USED_BY). */
    public record SpecItem(ItemDto item, List<Via> via, List<ItemDto> children) {}

    /**
     * One link that reached the item. {@code up}: the link leads from the item to the page (it shows the link's reverse
     * label); {@code through}: the root's child or the requirement it joins, null for the root itself.
     */
    public record Via(LinkType type, boolean up, Map<String, Object> attrs, Long through) {}

    /** The fields of {@code template.type()} as the items of 업무 {@code bizId} show them (null: no 업무). */
    public record Template(Long bizId, ResolvedTemplate template) {}
}
