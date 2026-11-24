package req.excel;

import java.util.List;
import java.util.Map;
import req.meta.ItemType;

/**
 * What to export: the items in this order, and the columns by the keys the client's {@code buildColumns} produces
 * ({@code rowNum}, {@code code}, {@code fields.<key>}, {@code link:<TYPE>:out|in}, {@code count:comments}, ...).
 * {@code widths} are pixel widths by column key; the sheet gets pixels / 7.
 */
public record ExportSpec(long projectId, ItemType type, List<Long> itemIds, List<String> columns, Map<String, Integer> widths) {

    public ExportSpec {
        itemIds = itemIds == null ? List.of() : itemIds;
        columns = columns == null ? List.of() : columns;
        widths = widths == null ? Map.of() : widths;
    }

    ExportSpec inProject(long p) {
        return new ExportSpec(p, type, itemIds, columns, widths);
    }
}
