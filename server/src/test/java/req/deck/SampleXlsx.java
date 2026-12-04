package req.deck;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import org.apache.poi.ss.usermodel.ClientAnchor;
import org.apache.poi.ss.usermodel.FillPatternType;
import org.apache.poi.ss.usermodel.HorizontalAlignment;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xssf.usermodel.XSSFCellStyle;
import org.apache.poi.xssf.usermodel.XSSFColor;
import org.apache.poi.xssf.usermodel.XSSFComment;
import org.apache.poi.xssf.usermodel.XSSFDrawing;
import org.apache.poi.xssf.usermodel.XSSFFont;
import org.apache.poi.xssf.usermodel.XSSFFormulaEvaluator;
import org.apache.poi.xssf.usermodel.XSSFRichTextString;
import org.apache.poi.xssf.usermodel.XSSFRow;
import org.apache.poi.xssf.usermodel.XSSFSheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;

/** A small .xlsx made with POI, laid out as a 예외사항 sheet: a merged title, a bold filled header, a formula, a note. */
public final class SampleXlsx {

    private SampleXlsx() {}

    /**
     * Sheet 1 "예외사항": A1:C1 merged title, row 2 a bold yellow header, rows 3 and 4 values (B4 = B3*2, a note on A3, a line
     * break in C3), column D hidden with a value. Sheet 2 "메모" is hidden.
     */
    public static byte[] exceptions() throws IOException {
        try (XSSFWorkbook book = new XSSFWorkbook(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            XSSFSheet sh = book.createSheet("예외사항");
            XSSFCellStyle header = book.createCellStyle();
            XSSFFont bold = book.createFont();
            bold.setBold(true);
            header.setFont(bold);
            header.setFillForegroundColor(new XSSFColor(new byte[] {(byte) 0xff, (byte) 0xff, 0}, null));
            header.setFillPattern(FillPatternType.SOLID_FOREGROUND);
            header.setAlignment(HorizontalAlignment.CENTER);
            XSSFCellStyle wrap = book.createCellStyle();
            wrap.setWrapText(true);

            sh.createRow(0).createCell(0).setCellValue("주문 예외사항");
            sh.addMergedRegion(new CellRangeAddress(0, 0, 0, 2));
            XSSFRow head = sh.createRow(1);
            String[] names = {"구분", "증거금률", "처리"};
            for (int c = 0; c < names.length; c++) {
                head.createCell(c).setCellValue(names[c]);
                head.getCell(c).setCellStyle(header);
            }
            XSSFRow r3 = sh.createRow(2);
            r3.createCell(0).setCellValue("미수 계좌");
            r3.createCell(1).setCellValue(0.4);
            r3.createCell(2).setCellValue("주문 거부\n안내 팝업");
            r3.getCell(2).setCellStyle(wrap);
            r3.createCell(3).setCellValue("내부용");
            XSSFRow r4 = sh.createRow(3);
            r4.createCell(0).setCellValue("신용 계좌");
            r4.createCell(1).setCellFormula("B3*2");
            sh.setColumnHidden(3, true);
            sh.setColumnWidth(0, 20 * 256);

            XSSFDrawing drawing = sh.createDrawingPatriarch();
            ClientAnchor anchor = book.getCreationHelper().createClientAnchor();
            anchor.setRow1(2);
            anchor.setCol1(0);
            XSSFComment note = drawing.createCellComment(anchor);
            note.setString(new XSSFRichTextString("미수 동결 계좌 포함"));
            r3.getCell(0).setCellComment(note);

            book.createSheet("메모").createRow(0).createCell(0).setCellValue("숨긴 시트");
            book.setSheetHidden(1, true);
            XSSFFormulaEvaluator.evaluateAllFormulaCells(book);
            book.write(out);
            return out.toByteArray();
        }
    }
}
