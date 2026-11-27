package req.excel;

import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.dhatim.fastexcel.reader.Cell;
import org.dhatim.fastexcel.reader.CellType;
import org.dhatim.fastexcel.reader.ReadableWorkbook;
import org.dhatim.fastexcel.reader.ReadingOptions;
import org.dhatim.fastexcel.reader.Row;
import org.dhatim.fastexcel.reader.Sheet;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import req.common.ApiException;

/**
 * Reads an xlsx into cleaned cells ({@link CellText#clean}), streaming row by row. A cell is a String, a BigDecimal, a
 * Boolean, a LocalDate or LocalDateTime (a number in a date format), or null. A formula cell is its cached value.
 * Blank rows are left out and trailing blank cells dropped.
 */
final class SheetReader {

    /** One sheet's rows with a value, in order. */
    record Grid(int index, String name, List<GridRow> rows) {}

    /** {@code rowNum} is 1-based as Excel shows it; {@code cells[0]} is column A. */
    record GridRow(int rowNum, Object[] cells) {

        Object cell(int col) {
            return col < cells.length ? cells[col] : null;
        }
    }

    static final int SAMPLE_ROWS = 20;
    private static final Logger log = LoggerFactory.getLogger(SheetReader.class);
    private static final ReadingOptions OPTIONS = new ReadingOptions(true, false);
    /** Built-in number formats that are dates (with Korean Excel's locale ones): 14-17, 22, 27-31, 36, 50-58. */
    private static final Set<Integer> DATE_FORMAT_IDS = Set.of(14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58);
    private static final Pattern NOT_A_CODE = Pattern.compile("\"[^\"]*\"|\\\\.|\\[[^]]*]");
    private static final LocalDateTime EPOCH_1900 = LocalDate.of(1899, 12, 30).atStartOfDay();
    private static final LocalDateTime EPOCH_1904 = LocalDate.of(1904, 1, 1).atStartOfDay();

    private SheetReader() {}

    /** Whether the bytes start like an xlsx (a zip); an old binary .xls is refused with its own message. */
    static void checkHeader(byte[] head) {
        if (ReadableWorkbook.isOLE2Header(head)) {
            throw invalid("xls 형식은 읽을 수 없습니다. 엑셀에서 'Excel 통합 문서(*.xlsx)'로 저장한 뒤 올려 주세요.");
        }
        if (!ReadableWorkbook.isOOXMLZipHeader(head)) throw invalid("엑셀(xlsx) 파일이 아닙니다.");
    }

    /** Every sheet with its size and rows 1 to {@value #SAMPLE_ROWS} as text. */
    static List<ImportUpload.Sheet> describe(Path file) {
        return withWorkbook(file, wb -> {
            List<ImportUpload.Sheet> out = new ArrayList<>();
            for (Sheet s : wb.getSheets().toList()) {
                int[] last = {0};
                int[] width = {0};
                List<Object[]> head = new ArrayList<>();
                try (Stream<Row> rows = s.openStream()) {
                    rows.forEach(r -> {
                        Object[] cells = cells(wb, r);
                        if (cells.length == 0) return;
                        last[0] = r.getRowNum();
                        width[0] = Math.max(width[0], cells.length);
                        if (r.getRowNum() <= SAMPLE_ROWS) {
                            while (head.size() < r.getRowNum() - 1) head.add(new Object[0]);
                            head.add(cells);
                        }
                    });
                }
                List<List<String>> sample = new ArrayList<>();
                for (Object[] cells : head) {
                    List<String> texts = new ArrayList<>();
                    for (int c = 0; c < width[0]; c++) {
                        String t = c < cells.length ? CellText.text(cells[c]) : null;
                        texts.add(t == null ? "" : t);
                    }
                    sample.add(texts);
                }
                out.add(new ImportUpload.Sheet(s.getIndex(), s.getName(), last[0], width[0], sample));
            }
            return out;
        });
    }

    /** The data rows read, and how many non-blank rows {@code keep} turned down (neither kept nor counted). */
    record Rows(List<Grid> grids, int dropped) {}

    /**
     * The rows of one sheet (or of every sheet, {@code sheet < 0}) from {@code fromRow} on, blank ones left out, and of
     * the rest only those {@code keep} takes (null: all). More than {@code maxRows} kept rows in all is 400
     * TOO_MANY_ROWS, found without reading further.
     */
    static Rows read(Path file, int sheet, int fromRow, int maxRows, Predicate<Object[]> keep) {
        return withWorkbook(file, wb -> {
            List<Sheet> sheets = wb.getSheets().toList();
            List<Grid> out = new ArrayList<>();
            int[] count = {0, 0}; // kept, dropped
            for (Sheet s : sheets) {
                if (sheet >= 0 && s.getIndex() != sheet) continue;
                List<GridRow> rows = new ArrayList<>();
                try (Stream<Row> stream = s.openStream()) {
                    stream.filter(r -> r.getRowNum() >= fromRow).forEach(r -> {
                        Object[] cells = cells(wb, r);
                        if (cells.length == 0) return;
                        if (keep != null && !keep.test(cells)) {
                            count[1]++;
                            return;
                        }
                        if (++count[0] > maxRows) {
                            throw new ApiException(HttpStatus.BAD_REQUEST, "TOO_MANY_ROWS",
                                    "한 번에 " + String.format("%,d", maxRows) + "행까지 가져올 수 있습니다.");
                        }
                        rows.add(new GridRow(r.getRowNum(), cells));
                    });
                }
                out.add(new Grid(s.getIndex(), s.getName(), rows));
            }
            return new Rows(out, count[1]);
        });
    }

    /** One row's cells of one sheet, cleaned; empty when the row is blank or past the end. */
    static Object[] row(Path file, int sheet, int rowNum) {
        return withWorkbook(file, wb -> {
            Sheet s = wb.getSheet(sheet).orElse(null);
            if (s == null) return new Object[0];
            try (Stream<Row> rows = s.openStream()) {
                return rows.filter(r -> r.getRowNum() == rowNum).findFirst().map(r -> cells(wb, r)).orElse(new Object[0]);
            }
        });
    }

    /** Rows 1 to {@code n} of one sheet, cleaned, in one read; a blank row or one past the end is empty. */
    static List<Object[]> firstRows(Path file, int sheet, int n) {
        return withWorkbook(file, wb -> {
            List<Object[]> out = new ArrayList<>();
            for (int i = 0; i < n; i++) out.add(new Object[0]);
            Sheet s = wb.getSheet(sheet).orElse(null);
            if (s == null) return out;
            try (Stream<Row> rows = s.openStream()) {
                rows.takeWhile(r -> r.getRowNum() <= n).forEach(r -> out.set(r.getRowNum() - 1, cells(wb, r)));
            }
            return out;
        });
    }

    private interface WorkbookFn<T> {
        T apply(ReadableWorkbook wb) throws IOException;
    }

    private static <T> T withWorkbook(Path file, WorkbookFn<T> fn) {
        if (!Files.exists(file)) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", ImportSession.GONE);
        try (ReadableWorkbook wb = new ReadableWorkbook(file.toFile(), OPTIONS)) { // a zip on disk: never read into memory
            return fn.apply(wb);
        } catch (ApiException e) {
            throw e;
        } catch (IOException | RuntimeException e) {
            // most often a damaged or odd file, but a bug of ours reads the same to the user: the log tells them apart
            log.warn("Could not read the import file {}", file.getFileName(), e);
            throw invalid("엑셀 파일을 읽을 수 없습니다. 파일이 손상되지 않았는지 확인해 주세요.");
        }
    }

    /** The row's cleaned cells without trailing blanks; empty when the row is blank. */
    private static Object[] cells(ReadableWorkbook wb, Row r) {
        int n = r.getCellCount();
        Object[] out = new Object[n];
        int end = 0;
        for (int c = 0; c < n; c++) {
            Object v = CellText.clean(value(wb, r.getCell(c)));
            out[c] = v;
            if (v != null) end = c + 1;
        }
        return end == n ? out : Arrays.copyOf(out, end);
    }

    private static Object value(ReadableWorkbook wb, Cell c) {
        if (c == null) return null;
        CellType t = c.getType();
        if (t == CellType.EMPTY || t == CellType.ERROR) return null;
        Object v = c.getValue(); // a formula's cached value
        if (v instanceof BigDecimal d && isDateFormat(c)) return date(wb, d);
        return v;
    }

    private static boolean isDateFormat(Cell c) {
        Integer id = c.getDataFormatId();
        if (id != null && DATE_FORMAT_IDS.contains(id)) return true;
        String f = c.getDataFormatString();
        if (f == null) return false;
        String codes = NOT_A_CODE.matcher(f).replaceAll("").toLowerCase(java.util.Locale.ROOT);
        return codes.indexOf('y') >= 0 || codes.indexOf('d') >= 0;
    }

    /** An Excel serial day as a date, with its time when it has one. */
    private static Object date(ReadableWorkbook wb, BigDecimal serial) {
        double d = serial.doubleValue();
        if (d < 0 || d > 2_958_465) return serial; // outside 1900-01-01..9999-12-31: not a date after all
        long days = (long) Math.floor(d);
        long seconds = Math.round((d - days) * 86_400);
        LocalDateTime t = (wb.isDate1904() ? EPOCH_1904 : EPOCH_1900).plusDays(days).plusSeconds(seconds);
        return t.toLocalTime().equals(LocalTime.MIDNIGHT) ? t.toLocalDate() : t;
    }

    static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_FILE", message);
    }
}
