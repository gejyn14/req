package req.excel;

import java.util.List;
import java.util.Map;
import req.meta.ItemType;

/**
 * How to read an uploaded workbook. {@code sheet} is the 0-based sheet index, or -1 for every sheet; {@code headerRow}
 * is 1-based (0 = no header row) and data rows start at {@code dataStartRow} (1-based, after the header row).
 * {@code matchOnCode}: a row whose code (within its parent, for a child type) is already in the list updates that item;
 * {@code createMissing}: a row that matches nothing is added (otherwise skipped). {@code defaults} fill new rows where
 * their cell is blank: {@code biz} and {@code system} (an id, or a code or name), {@code origin} (현행/신규). A row whose
 * code or name contains {@code skipIfContains} is skipped. {@code preset} names a {@link ImportPresets} rule set.
 */
public record ImportRequest(int sheet, int headerRow, int dataStartRow, ItemType type, List<ColumnMap> mapping, boolean matchOnCode,
        boolean createMissing, Map<String, Object> defaults, String skipIfContains, String preset) {

    public ImportRequest {
        mapping = mapping == null ? List.of() : List.copyOf(mapping);
        defaults = defaults == null ? Map.of() : Map.copyOf(defaults);
    }
}
