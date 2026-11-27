package req.baseline;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import req.baseline.BaselineRepository.DocPair;
import req.baseline.BaselineRepository.ItemPair;
import req.baseline.ListChanges.Mark;
import req.baseline.ListChanges.RowChange;
import req.common.ApiException;
import req.item.ItemDto;
import req.meta.ItemType;

/**
 * 무엇이 바뀌었나: one list between two points, each a baseline or now. The database hands over only the rows that differ
 * (a cell, the fields, the document or its drawing), from one snapshot; each is then compared as 기준선 비교 compares one
 * item, so a rich text only restyled, or a document only restyled, is no change.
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

        List<RowChange> rows = new ArrayList<>();
        List<ItemDto> others = new ArrayList<>();
        for (ItemPair p : items.values()) {
            if (p.older() == null || p.newer() == null) {
                boolean added = p.older() == null;
                rows.add(new RowChange(added ? p.newer().id() : p.older().id(), added ? Mark.ADDED : Mark.REMOVED, List.of(), false, false));
                if (added == atIsOlder) others.add(added ? p.newer() : p.older());
                continue;
            }
            DocPair d = docs.remove(p.older().id());
            DocumentDiff doc = d == null ? null : DocumentDiff.of(type, d.older(), d.newer());
            changed(rows, p.older().id(), BaselineService.changed(p.older(), p.newer()), doc);
        }
        for (DocPair d : docs.values()) {
            if (items.containsKey(d.itemId())) continue;
            changed(rows, d.itemId(), List.of(), DocumentDiff.of(type, d.older(), d.newer()));
        }
        others.sort(Comparator.comparing(ItemDto::sortKey).thenComparingLong(ItemDto::id));
        return new ListChanges(older, newer, rows, others);
    }

    private static void changed(List<RowChange> rows, long id, List<String> cells, DocumentDiff doc) {
        boolean document = doc != null && !doc.blocks().isEmpty();
        boolean drawing = doc != null && doc.drawingChanged();
        if (!cells.isEmpty() || document || drawing) rows.add(new RowChange(id, Mark.CHANGED, cells, document, drawing));
    }

    private static boolean takenBefore(BaselineView a, BaselineView b) {
        int c = a.createdAt().compareTo(b.createdAt());
        return c != 0 ? c < 0 : a.id() < b.id();
    }
}
