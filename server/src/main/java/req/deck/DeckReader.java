package req.deck;

import java.awt.Color;
import java.awt.Dimension;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.geom.Rectangle2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import javax.imageio.ImageIO;
import org.apache.poi.common.usermodel.fonts.FontInfo;
import org.apache.poi.openxml4j.exceptions.InvalidFormatException;
import org.apache.poi.openxml4j.opc.OPCPackage;
import org.apache.poi.openxml4j.opc.PackageAccess;
import org.apache.poi.sl.draw.DrawFontManagerDefault;
import org.apache.poi.sl.draw.Drawable;
import org.apache.poi.sl.usermodel.Placeholder;
import org.apache.poi.xslf.usermodel.XMLSlideShow;
import org.apache.poi.xslf.usermodel.XSLFGroupShape;
import org.apache.poi.xslf.usermodel.XSLFNotes;
import org.apache.poi.xslf.usermodel.XSLFShape;
import org.apache.poi.xslf.usermodel.XSLFSlide;
import org.apache.poi.xslf.usermodel.XSLFTable;
import org.apache.poi.xslf.usermodel.XSLFTableCell;
import org.apache.poi.xslf.usermodel.XSLFTableRow;
import org.apache.poi.xslf.usermodel.XSLFTextShape;

/**
 * One .pptx opened read-only from disk with Apache POI: its slide size, each slide's text with where it stands, and each
 * slide drawn as a PNG. Not thread-safe; open one per job.
 */
final class DeckReader implements AutoCloseable {

    /** A text shape, in points from the slide's top left. */
    record Box(double x, double y, double w, double h, String text) {}

    record Slide(int no, String title, String body, String notes, List<Box> boxes, boolean hidden) {}

    /** A slide's picture and its thumbnail, as PNG. */
    record Drawn(byte[] image, byte[] thumb) {}

    /** The file is no .pptx POI can open: another format, damaged, or locked with a password. */
    static final class Unreadable extends Exception {
        Unreadable(Throwable cause) {
            super(cause);
        }
    }

    private final OPCPackage pkg;
    private final XMLSlideShow show;
    private final Fonts fonts;

    private DeckReader(OPCPackage pkg, XMLSlideShow show, String fontFamily) {
        this.pkg = pkg;
        this.show = show;
        this.fonts = new Fonts(fontFamily);
    }

    /** {@code fontFamily}: the font every slide font is drawn in, or null to keep each slide's own. */
    static DeckReader open(Path file, String fontFamily) throws Unreadable {
        OPCPackage pkg = null;
        try {
            pkg = OPCPackage.open(file.toFile(), PackageAccess.READ);
            return new DeckReader(pkg, new XMLSlideShow(pkg), fontFamily);
        } catch (InvalidFormatException | RuntimeException e) {
            if (pkg != null) pkg.revert();
            throw new Unreadable(e);
        }
    }

    Dimension size() {
        return show.getPageSize();
    }

    int count() {
        return show.getSlides().size();
    }

    List<Slide> slides() {
        List<Slide> out = new ArrayList<>();
        for (XSLFSlide s : show.getSlides()) {
            List<Box> boxes = new ArrayList<>();
            collect(s.getShapes(), boxes);
            boxes.sort(READING);
            String body = String.join("\n", boxes.stream().map(Box::text).toList());
            String title = s.getTitle();
            if (title == null || title.isBlank()) title = boxes.isEmpty() ? "" : boxes.getFirst().text().lines().findFirst().orElse("");
            out.add(new Slide(s.getSlideNumber(), oneLine(title), body, notes(s), boxes, s.isHidden()));
        }
        return out;
    }

    /** Slide {@code no} (1-based) drawn {@code width} pixels wide on white, and shrunk to {@code thumbWidth}. */
    Drawn draw(int no, int width, int thumbWidth) throws IOException {
        Dimension page = size();
        double scale = (double) width / page.width;
        BufferedImage img = new BufferedImage(width, Math.max(1, (int) Math.round(page.height * scale)), BufferedImage.TYPE_INT_RGB);
        Graphics2D g = img.createGraphics();
        try {
            g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
            g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
            g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC);
            g.setRenderingHint(RenderingHints.KEY_FRACTIONALMETRICS, RenderingHints.VALUE_FRACTIONALMETRICS_ON);
            g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
            g.setRenderingHint(Drawable.FONT_HANDLER, fonts);
            g.setPaint(Color.WHITE);
            g.fillRect(0, 0, img.getWidth(), img.getHeight());
            g.scale(scale, scale);
            show.getSlides().get(no - 1).draw(g);
        } finally {
            g.dispose();
        }
        return new Drawn(png(img), png(shrink(img, thumbWidth)));
    }

    @Override
    public void close() {
        pkg.revert();
    }

    // ---- text

    /** Top to bottom, then left to right; shapes within 6pt of each other's top count as one line. */
    private static final Comparator<Box> READING = Comparator.<Box>comparingLong(b -> Math.round(b.y() / 6))
            .thenComparingDouble(Box::x);

    private static void collect(List<XSLFShape> shapes, List<Box> out) {
        for (XSLFShape sh : shapes) {
            switch (sh) {
                case XSLFGroupShape g -> collect(g.getShapes(), out);
                case XSLFTextShape t -> add(out, t.getAnchor(), t.getText());
                case XSLFTable t -> add(out, t.getAnchor(), table(t));
                default -> {}
            }
        }
    }

    private static void add(List<Box> out, Rectangle2D a, String text) {
        if (text == null || text.isBlank() || a == null) return;
        out.add(new Box(round(a.getX()), round(a.getY()), round(a.getWidth()), round(a.getHeight()), text.strip().replace("\r", "\n")));
    }

    /** Rows on lines, cells split by " | ". */
    private static String table(XSLFTable t) {
        List<String> rows = new ArrayList<>();
        for (XSLFTableRow r : t.getRows()) {
            List<String> cells = new ArrayList<>();
            for (XSLFTableCell c : r.getCells()) cells.add(c.getText() == null ? "" : oneLine(c.getText()));
            if (cells.stream().anyMatch(c -> !c.isBlank())) rows.add(String.join(" | ", cells));
        }
        return String.join("\n", rows);
    }

    private static String notes(XSLFSlide s) {
        XSLFNotes n = s.getNotes();
        if (n == null) return "";
        List<String> parts = new ArrayList<>();
        for (XSLFShape sh : n.getShapes()) {
            if (sh instanceof XSLFTextShape t && t.getPlaceholder() == Placeholder.BODY && t.getText() != null && !t.getText().isBlank()) {
                parts.add(t.getText().strip());
            }
        }
        return String.join("\n", parts);
    }

    private static String oneLine(String s) {
        return s.replaceAll("\\s+", " ").strip();
    }

    private static double round(double v) {
        return Math.round(v * 10) / 10.0;
    }

    // ---- pictures

    private static BufferedImage shrink(BufferedImage img, int width) {
        BufferedImage cur = img;
        // Halving in steps keeps lines and small letters that one big bilinear step drops.
        while (cur.getWidth() / 2 >= width) cur = scaled(cur, cur.getWidth() / 2);
        return cur.getWidth() == width ? cur : scaled(cur, width);
    }

    private static BufferedImage scaled(BufferedImage img, int width) {
        int height = Math.max(1, (int) Math.round((double) img.getHeight() * width / img.getWidth()));
        BufferedImage out = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = out.createGraphics();
        try {
            g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
            g.drawImage(img, 0, 0, width, height, null);
        } finally {
            g.dispose();
        }
        return out;
    }

    private static byte[] png(BufferedImage img) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(img, "png", out);
        return out.toByteArray();
    }

    // ---- fonts

    /**
     * Every font of a slide drawn in one family, so slides made with 맑은 고딕 (which may not be carried in) come out alike
     * on every server. Symbol fonts keep POI's own handling of their bullets.
     */
    private static final class Fonts extends DrawFontManagerDefault {
        private final String family;

        Fonts(String family) {
            this.family = family;
        }

        @Override
        public FontInfo getMappedFont(Graphics2D g, FontInfo font) {
            if (family == null || font == null || knownSymbolFonts.contains(font.getTypeface())) return super.getMappedFont(g, font);
            return (FontInfo) () -> family;
        }
    }
}
