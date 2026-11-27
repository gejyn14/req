package req.item;

import java.time.Instant;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import req.auth.UserPrincipal;
import req.common.ApiException;

/** Reading item history, viewing an item as of a past time, and restoring one field from a history row. */
@Service
public class HistoryService {

    private final ItemRepository repo;
    private final ItemService items;

    public HistoryService(ItemRepository repo, ItemService items) {
        this.repo = repo;
        this.items = items;
    }

    /** Oldest first. */
    public List<HistoryEntry> list(long itemId) {
        items.get(itemId);
        return repo.history(itemId);
    }

    /**
     * The item as it was at {@code at}: the current state with every later change undone, newest first. 404 when the item
     * was created after {@code at}. Version and updated-by/at are those of that moment.
     */
    public ItemDto asOf(long itemId, Instant at) {
        ItemRow r = ItemRow.of(items.get(itemId));
        int undone = 0;
        for (HistoryEntry h : repo.historyAfter(itemId, at)) {
            switch (h.op()) {
                case "CREATE" -> throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "그 시점에는 없던 항목입니다.");
                case "UPDATE" -> {
                    FieldAddress a = FieldAddress.parse(h.field());
                    if (a == null) continue; // a link or attachment row: not an item value
                    r.set(a, h.oldValue());
                }
                case "MOVE" -> r.sortKey = (String) h.oldValue();
                case "EVENT" -> {
                    continue; // a round, an answer, a flag: no item value and no version
                }
                default -> { } // DELETE and RESTORE change no value
            }
            undone += h.edits();
        }
        if (undone > 0) {
            r.version -= undone;
            repo.lastHistoryAtOrBefore(itemId, at).ifPresent(h -> {
                r.updatedBy = h.changedBy();
                r.updatedAt = h.changedAt();
            });
        }
        return r.dto();
    }

    /** Writes the row's old value back as a new batch, under the same permission rules as any edit. */
    public BatchResult restoreField(UserPrincipal u, long historyId) {
        HistoryEntry h = repo.historyEntry(historyId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "이력을 찾을 수 없습니다."));
        if (!"UPDATE".equals(h.op()) || FieldAddress.parse(h.field()) == null) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "이 이력은 값을 되돌릴 수 없습니다.");
        }
        long projectId = repo.projectOf(h.itemId()).orElseThrow(ItemService::notFound);
        return items.applyAlone(u, projectId, new Batch(List.of(), List.of(new FieldEdit(h.itemId(), h.field(), h.oldValue())), List.of(),
                List.of(), List.of()));
    }
}
