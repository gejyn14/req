package req.excel;

import java.util.List;
import java.util.UUID;

/**
 * An uploaded workbook: its sheets ({@code sample}: rows 1 to 20 as text, each padded to {@code colCount}) and a
 * suggested request, from a saved mapping whose header matches ({@code suggestedName} names it) or from header labels.
 */
public record ImportUpload(UUID importId, String fileName, List<Sheet> sheets, ImportRequest suggested, String suggestedName) {

    /** {@code rowCount}: the last row with a value (1-based); {@code colCount}: the widest row's last value. */
    public record Sheet(int index, String name, int rowCount, int colCount, List<List<String>> sample) {}
}
