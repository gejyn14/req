package req.baseline;

import java.util.List;
import req.item.ItemDto;

/**
 * What changed in one list between two points: {@code older} and {@code newer} in time order ({@code newer} null: now),
 * each row added, removed or changed from the one to the other, and {@code others}, the items of the point compared
 * against that the list's own point lacks (the rows it draws besides its own), in list order.
 */
public record ListChanges(BaselineView older, BaselineView newer, List<RowChange> rows, List<ItemDto> others) {

    /** 추가, 삭제, 변경; pinned with the client by web/src/baseline/changes.ts. */
    public enum Mark { ADDED, REMOVED, CHANGED }

    /**
     * {@code cells}: the cell addresses whose values differ (as BaselineDiff#changed); {@code document}: the document's
     * text changed, by block; {@code drawing}: its drawing changed (DocumentDiff).
     */
    public record RowChange(long id, Mark mark, List<String> cells, boolean document, boolean drawing) {}
}
