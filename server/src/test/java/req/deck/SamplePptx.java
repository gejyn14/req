package req.deck;

import java.awt.Color;
import java.awt.geom.Rectangle2D;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import org.apache.poi.sl.usermodel.Placeholder;
import org.apache.poi.sl.usermodel.ShapeType;
import org.apache.poi.xslf.usermodel.SlideLayout;
import org.apache.poi.xslf.usermodel.XMLSlideShow;
import org.apache.poi.xslf.usermodel.XSLFAutoShape;
import org.apache.poi.xslf.usermodel.XSLFGroupShape;
import org.apache.poi.xslf.usermodel.XSLFSlide;
import org.apache.poi.xslf.usermodel.XSLFTable;
import org.apache.poi.xslf.usermodel.XSLFTableRow;
import org.apache.poi.xslf.usermodel.XSLFTextBox;
import org.apache.poi.xslf.usermodel.XSLFTextShape;

/** Small .pptx files made with POI, as a 화면 기획 PPT is laid out: a title, boxes, a table, a group and notes. */
public final class SamplePptx {

    private SamplePptx() {}

    /** Two slides; {@code extra} is added to the first slide's box, so two versions differ. */
    public static byte[] twoSlides(String extra) throws IOException {
        try (XMLSlideShow show = new XMLSlideShow(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            XSLFSlide first = show.createSlide(show.getSlideMasters().getFirst().getLayout(SlideLayout.TITLE_ONLY));
            ((XSLFTextShape) first.getPlaceholder(0)).setText("주문 가능 수량 조회");
            XSLFAutoShape box = first.createAutoShape();
            box.setShapeType(ShapeType.RECT);
            box.setAnchor(new Rectangle2D.Double(40, 120, 300, 60));
            box.setLineColor(Color.GRAY);
            box.setText("가능 수량 = 예수금 / 증거금률" + extra);
            XSLFTable table = first.createTable();
            table.setAnchor(new Rectangle2D.Double(380, 120, 300, 80));
            for (String[] row : new String[][] {{"항목", "설명"}, {"미수", "0으로 보인다"}}) {
                XSLFTableRow r = table.addRow();
                for (String c : row) r.addCell().setText(c);
            }
            table.setColumnWidth(0, 120);
            table.setColumnWidth(1, 180);
            for (XSLFTextShape t : show.getNotesSlide(first).getPlaceholders()) {
                if (t.getTextType() == Placeholder.BODY) t.setText("증거금률은 업무 규칙을 따른다");
            }

            XSLFSlide second = show.createSlide();
            XSLFGroupShape group = second.createGroup();
            group.setAnchor(new Rectangle2D.Double(60, 60, 400, 200));
            group.setInteriorAnchor(new Rectangle2D.Double(60, 60, 400, 200));
            XSLFTextBox inGroup = group.createTextBox();
            inGroup.setAnchor(new Rectangle2D.Double(60, 60, 400, 40));
            inGroup.setText("미수 계좌 팝업");
            show.write(out);
            return out.toByteArray();
        }
    }
}
