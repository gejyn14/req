package req.excel;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.dhatim.fastexcel.Workbook;
import org.dhatim.fastexcel.Worksheet;

/**
 * 오류 행만 엑셀로 받기 (F38): the rows an import left out, as a workbook to fix and import again. Each sheet keeps its
 * header row on row 1 and the rows' cells in their own columns, so the same mapping reads it (header 1, data from 2);
 * the column after the widest says why, with the row number it had.
 */
final class ImportErrors {

    static final String REASON = "오류 이유";

    private ImportErrors() {}

    static String fileName(String uploaded) {
        String base = uploaded.toLowerCase(java.util.Locale.ROOT).endsWith(".xlsx") ? uploaded.substring(0, uploaded.length() - 5) : uploaded;
        return XlsxExporter.fileSafe(base.isBlank() ? "가져오기" : base) + " 오류 행.xlsx";
    }

    static void write(OutputStream out, Path upload, ImportRequest r, SheetReader.Rows rows, List<ImportPreview.Row> errors) throws IOException {
        Map<Integer, Map<Integer, ImportPreview.Row>> bySheet = new HashMap<>();
        for (ImportPreview.Row e : errors) bySheet.computeIfAbsent(e.sheet(), k -> new LinkedHashMap<>()).put(e.rowNum(), e);
        Workbook wb = new Workbook(out, "req", null);
        for (SheetReader.Grid g : rows.grids()) {
            Map<Integer, ImportPreview.Row> wanted = bySheet.get(g.index());
            if (wanted == null) continue;
            Object[] header = r.headerRow() > 0 ? SheetReader.row(upload, g.index(), r.headerRow()) : new Object[0];
            Map<String, String> labels = new HashMap<>();
            for (ColumnMap m : r.mapping()) {
                String t = m.col() < header.length ? CellText.text(header[m.col()]) : null;
                if (t != null) labels.putIfAbsent(m.target(), t);
            }
            List<SheetReader.GridRow> left = g.rows().stream().filter(x -> wanted.containsKey(x.rowNum())).toList();
            int width = header.length;
            for (SheetReader.GridRow x : left) width = Math.max(width, x.cells().length);
            Worksheet ws = wb.newWorksheet(XlsxExporter.sheetName(g.name()));
            for (int c = 0; c < header.length; c++) put(ws, 0, c, header[c]);
            ws.inlineString(0, width, REASON);
            int at = 1;
            for (SheetReader.GridRow x : left) {
                for (int c = 0; c < x.cells().length; c++) put(ws, at, c, x.cells()[c]);
                ws.inlineString(at, width, XlsxExporter.clean(reason(wanted.get(x.rowNum()), labels)));
                at++;
            }
        }
        wb.finish();
    }

    private static String reason(ImportPreview.Row row, Map<String, String> labels) {
        return row.rowNum() + "행: " + row.errors().stream()
                .map(e -> e.target() == null ? e.message() : labels.getOrDefault(e.target(), e.target()) + ": " + e.message())
                .collect(Collectors.joining(" / "));
    }

    private static void put(Worksheet ws, int r, int c, Object v) {
        switch (v) {
            case null -> { }
            case LocalDate d -> {
                ws.value(r, c, d);
                ws.style(r, c).format("yyyy-mm-dd").set();
            }
            case LocalDateTime d -> {
                ws.value(r, c, d);
                ws.style(r, c).format("yyyy-mm-dd hh:mm").set();
            }
            case Number n -> ws.value(r, c, n);
            case Boolean b -> ws.value(r, c, b);
            default -> {
                String s = XlsxExporter.clean(v.toString());
                if (!s.isEmpty()) ws.inlineString(r, c, s);
            }
        }
    }
}
