package req.baseline;

import java.util.List;
import req.item.ItemDto;

/**
 * What changed in one list between two points: {@code older} and {@code newer} in time order ({@code newer} null: now),
 * each row added, removed or changed from the one to the other, and {@code others}, the items of the point compared
 * against that the list's own point lacks (the rows it draws besides its own), in list order. A row at one point only,
 * of an 업무 the other point's 기준선 did not cover, is {@code OUTSIDE} (기준선 밖), and is never among {@code others}.
 */
public record ListChanges(BaselineView older, BaselineView newer, List<RowChange> rows, List<ItemDto> others) {

    /** 추가, 삭제, 변경, 기준선 밖; pinned with the client by web/src/baseline/changes.ts. */
    public enum Mark { ADDED, REMOVED, CHANGED, OUTSIDE }

    /**
     * {@code cells}: the cell addresses whose values differ (as BaselineDiff#changed); {@code document}: the document's
     * text changed, by block; {@code drawing}: its drawing changed (DocumentDiff); {@code children}: how many of its child
     * rows (컬럼, IO 항목, 속성) were added, removed or changed; {@code links}: how many links it gained or lost. A row
     * added or removed carries none of these.
     */
    public record RowChange(long id, Mark mark, List<String> cells, boolean document, boolean drawing, int children, int links) {}
}
