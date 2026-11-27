package req.baseline;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import req.baseline.BaselineRepository.DocPair;
import req.baseline.BaselineRepository.ItemPair;
import req.baseline.BaselineRepository.LinkEnd;
import req.baseline.ListChanges.Mark;
import req.baseline.ListChanges.RowChange;
import req.common.ApiException;
import req.item.ItemDto;
import req.meta.ItemType;

/**
 * 무엇이 바뀌었나: one list between two points, each a baseline or now. The database hands over only the rows that differ
 * (a cell, the fields, the document or its drawing), the child rows that differ, and the links one point holds alone,
 * from one snapshot; each is then compared as 기준선 비교 compares one item, so a rich text only restyled, or a document
 * only restyled, is no change. A row whose child rows or links changed is 변경 even when its own cells are the same.
 */
@Service
public class BaselineChanges {

    private final BaselineRepository repo;
    private final BaselineService baselines;

    BaselineChanges(BaselineRepository repo, BaselineService baselines) {
        this.repo = repo;
        this.baselines = baselines;
    }

    /** The list as of {@code at} (null: now) against {@code against} (null: now). 404 for another project's baseline. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public ListChanges between(long projectId, ItemType type, Long at, Long against) {
        if (Objects.equals(at, against)) throw new ApiException(HttpStatus.BAD_REQUEST, "SAME_POINT", "같은 시점끼리는 비교할 수 없습니다.");
        BaselineView atView = at == null ? null : baselines.find(projectId, at);
        BaselineView againstView = against == null ? null : baselines.find(projectId, against);
        boolean atIsOlder = atView != null && (againstView == null || takenBefore(atView, againstView));
        BaselineView older = atIsOlder ? atView : againstView;
        BaselineView newer = atIsOlder ? againstView : atView;
        Long newerId = newer == null ? null : newer.id();

        Map<Long, ItemPair> items = new LinkedHashMap<>();
        for (ItemPair p : repo.differingItems(projectId, type, older.id(), newerId)) items.put((p.older() != null ? p.older() : p.newer()).id(), p);
        Map<Long, DocPair> docs = new LinkedHashMap<>();
        for (DocPair d : repo.differingDocuments(projectId, type, older.id(), newerId)) docs.put(d.itemId(), d);

        Map<Long, Integer> children = type.child() == null ? Map.of() : children(repo.differingItems(projectId, type.child(), older.id(), newerId));
        Set<Long> common = common(older, newer);
        Map<Long, Integer> links = new HashMap<>();
        for (LinkEnd e : repo.differingLinks(projectId, type, older.id(), newerId, common != null)) {
            if (common == null || e.otherBiz() != null && common.contains(e.otherBiz())) links.merge(e.endId(), 1, Integer::sum);
        }

        List<RowChange> rows = new ArrayList<>();
        List<ItemDto> others = new ArrayList<>();
        for (ItemPair p : items.values()) {
            if (p.older() == null || p.newer() == null) {
                boolean added = p.older() == null;
                ItemDto one = added ? p.newer() : p.older();
                BaselineView lacking = added ? older : newer;
                boolean outside = lacking != null && !lacking.covers(one.bizId());
                rows.add(new RowChange(one.id(), outside ? Mark.OUTSIDE : added ? Mark.ADDED : Mark.REMOVED, List.of(), false, false, 0, 0));
                if (!outside && added == atIsOlder) others.add(one);
                continue;
            }
            long id = p.older().id();
            DocPair d = docs.remove(id);
            DocumentDiff doc = d == null ? null : DocumentDiff.of(type, d.older(), d.newer());
            changed(rows, id, BaselineService.changed(p.older(), p.newer()), doc, children.getOrDefault(id, 0), links.getOrDefault(id, 0));
        }
        // Rows the same in their own cells: at both points (a row at one only is in items), so 변경 when anything of theirs changed.
        Set<Long> rest = new LinkedHashSet<>(docs.keySet());
        rest.addAll(children.keySet());
        rest.addAll(links.keySet());
        for (long id : rest) {
            if (items.containsKey(id)) continue;
            DocPair d = docs.get(id);
            changed(rows, id, List.of(), d == null ? null : DocumentDiff.of(type, d.older(), d.newer()), children.getOrDefault(id, 0),
                    links.getOrDefault(id, 0));
        }
        others.sort(Comparator.comparing(ItemDto::sortKey).thenComparingLong(ItemDto::id));
        return new ListChanges(older, newer, rows, others);
    }

    /**
     * How many child rows changed under each parent: one added or removed counts for its parent, one moved for both, one
     * whose cells differ (by text, as 기준선 비교) for its parent.
     */
    private static Map<Long, Integer> children(List<ItemPair> pairs) {
        Map<Long, Integer> out = new HashMap<>();
        for (ItemPair p : pairs) {
            ItemDto a = p.older(), b = p.newer();
            if (a == null) out.merge(b.parentId(), 1, Integer::sum);
            else if (b == null) out.merge(a.parentId(), 1, Integer::sum);
            else if (!Objects.equals(a.parentId(), b.parentId())) {
                out.merge(a.parentId(), 1, Integer::sum);
                out.merge(b.parentId(), 1, Integer::sum);
            } else if (!BaselineService.changed(a, b).isEmpty()) out.merge(a.parentId(), 1, Integer::sum);
        }
        return out;
    }

    private static void changed(List<RowChange> rows, long id, List<String> cells, DocumentDiff doc, int children, int links) {
        boolean document = doc != null && !doc.blocks().isEmpty();
        boolean drawing = doc != null && doc.drawingChanged();
        if (!cells.isEmpty() || document || drawing || children > 0 || links > 0) {
            rows.add(new RowChange(id, Mark.CHANGED, cells, document, drawing, children, links));
        }
    }

    /**
     * The 업무 both points cover, null when both cover every 업무. A link to an item outside them is no change: one point
     * never kept it.
     */
    private static Set<Long> common(BaselineView older, BaselineView newer) {
        Set<Long> out = null;
        for (BaselineView v : new BaselineView[] {older, newer}) {
            if (v == null || v.biz() == null) continue;
            Set<Long> ids = new HashSet<>();
            v.biz().forEach(b -> ids.add(b.id()));
            if (out == null) out = ids;
            else out.retainAll(ids);
        }
        return out;
    }

    private static boolean takenBefore(BaselineView a, BaselineView b) {
        int c = a.createdAt().compareTo(b.createdAt());
        return c != 0 ? c < 0 : a.id() < b.id();
    }
}
