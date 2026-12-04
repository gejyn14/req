package req.deck;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.apache.poi.openxml4j.exceptions.InvalidFormatException;
import org.apache.poi.openxml4j.opc.OPCPackage;
import org.apache.poi.openxml4j.opc.PackageAccess;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.Comment;
import org.apache.poi.ss.usermodel.DataFormatter;
import org.apache.poi.ss.usermodel.FillPatternType;
import org.apache.poi.ss.usermodel.HorizontalAlignment;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xssf.usermodel.XSSFCellStyle;
import org.apache.poi.xssf.usermodel.XSSFColor;
import org.apache.poi.xssf.usermodel.XSSFFont;
import org.apache.poi.xssf.usermodel.XSSFSheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;

/**
 * One .xlsx read with Apache POI into what the 기획서 page draws and the AI reads: each sheet's cells as Excel shows them
 * (the value a formula last had, not one worked out again), with formulas, cell notes, merged cells, column widths and a
 * few looks (bold, colours, alignment, wrapping). Pictures and charts are left in the file.
 */
final class WorkbookReader {

    static final int MAX_SHEETS = 100;
    static final int MAX_ROWS = 5000;
    static final int MAX_COLS = 200;
    /** Cells with a value or a look, over the whole file; a sheet past it is cut. */
    static final int MAX_CELLS = 300_000;

    /** {@code s}: index into the sheet's styles, 0 for none. {@code f}: the formula, {@code n}: the cell's note. */
    record Value(int r, int c, String v, String f, String n, int s) {}

    /** Colours as #rrggbb. {@code align}: left, center or right; null for Excel's own (text left, numbers right). */
    record Style(boolean bold, boolean italic, String color, String fill, String align, boolean wrap) {}

    /** Merged cells as [first row, first column, last row, last column], 0-based. Widths in pixels. */
    record Grid(List<Integer> widths, List<Value> cells, List<int[]> merges, List<Style> styles, List<Integer> hiddenRows,
            List<Integer> hiddenCols) {}

    /** {@code rows} and {@code cols}: the sheet's used size, at most MAX_ROWS by MAX_COLS; {@code truncated} when it was bigger. */
    record Sheet(int no, String name, boolean hidden, int rows, int cols, boolean truncated, Grid grid) {}

    private WorkbookReader() {}

    static List<Sheet> read(Path file) throws DeckReader.Unreadable {
        OPCPackage pkg = null;
        try {
            pkg = OPCPackage.open(file.toFile(), PackageAccess.READ);
            try (XSSFWorkbook book = new XSSFWorkbook(pkg)) {
                DataFormatter format = new DataFormatter(Locale.KOREA);
                format.setUseCachedValuesForFormulaCells(true);
                List<Sheet> out = new ArrayList<>();
                int budget = MAX_CELLS;
                for (int i = 0; i < Math.min(book.getNumberOfSheets(), MAX_SHEETS); i++) {
                    Sheet s = sheet(book, i, format, budget);
                    budget -= s.grid().cells().size();
                    out.add(s);
                }
                return out;
            }
        } catch (InvalidFormatException | java.io.IOException | RuntimeException e) {
            if (pkg != null) pkg.revert();
            throw new DeckReader.Unreadable(e);
        }
    }

    private static Sheet sheet(XSSFWorkbook book, int index, DataFormatter format, int budget) {
        XSSFSheet sh = book.getSheetAt(index);
        int lastRow = -1;
        int lastCol = -1;
        for (Row row : sh) {
            for (org.apache.poi.ss.usermodel.Cell c : row) {
                if (c.getCellType() == CellType.BLANK || format.formatCellValue(c).isEmpty() && c.getCellComment() == null) continue;
                lastRow = Math.max(lastRow, c.getRowIndex());
                lastCol = Math.max(lastCol, c.getColumnIndex());
            }
        }
        List<CellRangeAddress> merged = sh.getMergedRegions();
        for (CellRangeAddress m : merged) {
            if (m.getFirstRow() <= lastRow && m.getFirstColumn() <= lastCol) {
                lastRow = Math.max(lastRow, m.getLastRow());
                lastCol = Math.max(lastCol, m.getLastColumn());
            }
        }
        int rows = Math.min(lastRow + 1, MAX_ROWS);
        int cols = Math.min(lastCol + 1, MAX_COLS);
        boolean truncated = lastRow + 1 > MAX_ROWS || lastCol + 1 > MAX_COLS;

        List<Value> cells = new ArrayList<>();
        Map<Style, Integer> styleIndex = new HashMap<>();
        List<Style> styles = new ArrayList<>();
        styles.add(new Style(false, false, null, null, null, false));
        styleIndex.put(styles.getFirst(), 0);
        List<Integer> hiddenRows = new ArrayList<>();
        rowsLoop:
        for (Row row : sh) {
            int r = row.getRowNum();
            if (r >= rows) break;
            if (row.getZeroHeight()) hiddenRows.add(r);
            for (org.apache.poi.ss.usermodel.Cell c : row) {
                int col = c.getColumnIndex();
                if (col >= cols) break;
                if (cells.size() >= budget) {
                    truncated = true;
                    break rowsLoop;
                }
                String v = format.formatCellValue(c);
                String f = c.getCellType() == CellType.FORMULA ? c.getCellFormula() : null;
                Comment note = c.getCellComment();
                String n = note == null || note.getString() == null ? null : note.getString().getString().strip();
                int s = style((XSSFCellStyle) c.getCellStyle(), styleIndex, styles);
                if (v.isEmpty() && f == null && n == null && s == 0) continue;
                cells.add(new Value(r, col, v, f, n == null || n.isEmpty() ? null : n, s));
            }
        }
        List<int[]> merges = new ArrayList<>();
        for (CellRangeAddress m : merged) {
            if (m.getFirstRow() >= rows || m.getFirstColumn() >= cols) continue;
            merges.add(new int[] {m.getFirstRow(), m.getFirstColumn(), Math.min(m.getLastRow(), rows - 1), Math.min(m.getLastColumn(), cols - 1)});
        }
        List<Integer> widths = new ArrayList<>();
        List<Integer> hiddenCols = new ArrayList<>();
        for (int c = 0; c < cols; c++) {
            widths.add(Math.max(8, Math.round(sh.getColumnWidthInPixels(c))));
            if (sh.isColumnHidden(c)) hiddenCols.add(c);
        }
        boolean hidden = book.isSheetHidden(index) || book.isSheetVeryHidden(index);
        return new Sheet(index + 1, book.getSheetName(index), hidden, rows, cols, truncated,
                new Grid(widths, cells, merges, styles, hiddenRows, hiddenCols));
    }

    private static int style(XSSFCellStyle cs, Map<Style, Integer> index, List<Style> styles) {
        XSSFFont font = cs.getFont();
        String fill = cs.getFillPattern() == FillPatternType.SOLID_FOREGROUND ? hex(cs.getFillForegroundColorColor()) : null;
        String color = hex(font.getXSSFColor());
        if ("#000000".equals(color)) color = null;
        if ("#ffffff".equals(fill)) fill = null;
        HorizontalAlignment a = cs.getAlignment();
        String align = switch (a) {
            case LEFT -> "left";
            case CENTER, CENTER_SELECTION -> "center";
            case RIGHT -> "right";
            default -> null;
        };
        Style s = new Style(font.getBold(), font.getItalic(), color, fill, align, cs.getWrapText());
        return index.computeIfAbsent(s, k -> {
            styles.add(k);
            return styles.size() - 1;
        });
    }

    private static String hex(XSSFColor c) {
        if (c == null || c.isAuto()) return null;
        byte[] rgb = c.getRGBWithTint();
        if (rgb == null) rgb = c.getRGB();
        if (rgb == null) return null;
        int o = rgb.length == 4 ? 1 : 0;
        return String.format("#%02x%02x%02x", rgb[o] & 0xff, rgb[o + 1] & 0xff, rgb[o + 2] & 0xff);
    }
}
