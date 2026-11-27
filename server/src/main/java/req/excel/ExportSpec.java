package req.excel;

import java.util.List;
import java.util.Map;
import req.meta.ItemType;

/**
 * What to export: the items in this order, and the columns by the keys the client's {@code buildColumns} produces
 * ({@code rowNum}, {@code code}, {@code fields.<key>}, {@code link:<TYPE>:out|in}, {@code count:comments}, ...).
 * {@code widths} are pixel widths by column key; the sheet gets pixels / 7. {@code baselineId}: the list as of that
 * 기준선, read from its copy with its frozen names and labels; null for the live list. {@code compare}: the list
 * compared with another point (무엇이 바뀌었나), which adds the {@code change:mark} and {@code change:cells} columns and
 * reads a row only that point has from it; null for none. {@code conditions}: what the list was narrowed by, in the
 * list's words (업무, a link's 상태 or 누락 점검, each filter), which the file name and a first row above the header carry;
 * empty for the whole list, whose header stays the first row.
 */
public record ExportSpec(long projectId, ItemType type, List<Long> itemIds, List<String> columns, Map<String, Integer> widths,
        Long baselineId, Compare compare, List<String> conditions) {

    /** The other point: a 기준선, or null for now. */
    public record Compare(Long against) {}

    public ExportSpec {
        itemIds = itemIds == null ? List.of() : itemIds;
        columns = columns == null ? List.of() : columns;
        widths = widths == null ? Map.of() : widths;
        conditions = conditions == null ? List.of() : conditions.stream().filter(c -> c != null && !c.isBlank()).map(String::strip).toList();
    }

    /** The live list. */
    public ExportSpec(long projectId, ItemType type, List<Long> itemIds, List<String> columns, Map<String, Integer> widths) {
        this(projectId, type, itemIds, columns, widths, null, null, List.of());
    }
}
