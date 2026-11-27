package req.doc;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import req.template.RichText;

/**
 * 기준선 비교 of a document's text: its readable copy (ProseMirror JSON) read as a list of blocks, and two such lists
 * compared. A block is a paragraph, a heading, a list item's paragraph, a table row (its cells' text joined), a code
 * block, a picture, an IO view, the drawing block or a rule; an empty paragraph is none. Two blocks are the same when
 * their kind, heading level and text are, so a block only restyled is the same.
 *
 * <p>The blocks both lists start and end with are passed over, and the rest is aligned by its longest common
 * subsequence. Within each run of blocks gone and blocks come between two kept ones, a gone block and a come block of one
 * kind, in order, are one changed block.
 */
public final class BlockDiff {

    public enum Kind { PARAGRAPH, HEADING, LIST_ITEM, TABLE_ROW, CODE, IMAGE, IO, DRAWING, RULE }

    /** {@code level}: a heading's (1 to 3), else 0. {@code text}: a picture's source, an IO view's 화면 id. */
    public record Block(Kind kind, int level, String text) {}

    public enum Change { ADDED, REMOVED, CHANGED }

    /** {@code before} is null for an added block, {@code after} for a removed one. */
    public record Edit(Change change, Block before, Block after) {}

    /** Past this many cells (blocks left on one side times the other), the rest is not aligned: each block of it is replaced. */
    static final long MAX_CELLS = 1_000_000;

    private BlockDiff() {}

    /** The blocks of a readable copy's doc, in order; none for null. */
    public static List<Block> blocks(Map<?, ?> doc) {
        List<Block> out = new ArrayList<>();
        if (doc != null) walk(doc, false, out);
        return out;
    }

    private static void walk(Map<?, ?> node, boolean inList, List<Block> out) {
        switch (String.valueOf(node.get("type"))) {
            case "paragraph" -> text(out, inList ? Kind.LIST_ITEM : Kind.PARAGRAPH, 0, RichText.inline(node));
            case "heading" -> text(out, Kind.HEADING, node.get("attrs") instanceof Map<?, ?> a && a.get("level") instanceof Number n ? n.intValue() : 1,
                    RichText.inline(node));
            case "codeBlock" -> text(out, Kind.CODE, 0, RichText.inline(node));
            case "table" -> {
                for (Map<?, ?> row : children(node)) {
                    List<String> cells = new ArrayList<>();
                    for (Map<?, ?> cell : children(row)) {
                        List<Block> inCell = new ArrayList<>();
                        for (Map<?, ?> c : children(cell)) walk(c, false, inCell);
                        cells.add(String.join(" ", inCell.stream().map(Block::text).toList()));
                    }
                    out.add(new Block(Kind.TABLE_ROW, 0, String.join(" | ", cells)));
                }
            }
            case "image" -> out.add(new Block(Kind.IMAGE, 0, attr(node, "src")));
            case "screenIo" -> out.add(new Block(Kind.IO, 0, attr(node, "screen")));
            case "screenDrawing" -> out.add(new Block(Kind.DRAWING, 0, ""));
            case "horizontalRule" -> out.add(new Block(Kind.RULE, 0, ""));
            case "bulletList", "orderedList", "listItem" -> {
                for (Map<?, ?> c : children(node)) walk(c, true, out);
            }
            default -> {
                for (Map<?, ?> c : children(node)) walk(c, inList, out);
            }
        }
    }

    private static void text(List<Block> out, Kind kind, int level, String text) {
        if (!text.isBlank()) out.add(new Block(kind, level, text));
    }

    private static String attr(Map<?, ?> node, String key) {
        Object v = node.get("attrs") instanceof Map<?, ?> a ? a.get(key) : null;
        return v == null ? "" : v.toString();
    }

    private static List<Map<?, ?>> children(Map<?, ?> node) {
        List<Map<?, ?>> out = new ArrayList<>();
        if (node.get("content") instanceof List<?> l) for (Object c : l) if (c instanceof Map<?, ?> m) out.add(m);
        return out;
    }

    /** What changed from {@code before} to {@code after}, in document order. */
    public static List<Edit> diff(List<Block> before, List<Block> after) {
        int start = 0;
        while (start < before.size() && start < after.size() && before.get(start).equals(after.get(start))) start++;
        int endA = before.size();
        int endB = after.size();
        while (endA > start && endB > start && before.get(endA - 1).equals(after.get(endB - 1))) {
            endA--;
            endB--;
        }
        List<Block> a = before.subList(start, endA);
        List<Block> b = after.subList(start, endB);
        List<Edit> out = new ArrayList<>();
        List<Block> gone = new ArrayList<>();
        List<Block> come = new ArrayList<>();
        if ((long) a.size() * b.size() > MAX_CELLS) {
            gone.addAll(a);
            come.addAll(b);
            run(gone, come, out);
            return out;
        }
        Map<Block, Integer> ids = new HashMap<>();
        int[] x = new int[a.size()];
        int[] y = new int[b.size()];
        for (int i = 0; i < x.length; i++) x[i] = ids.computeIfAbsent(a.get(i), k -> ids.size());
        for (int j = 0; j < y.length; j++) y[j] = ids.computeIfAbsent(b.get(j), k -> ids.size());
        int n = x.length;
        int m = y.length;
        int w = m + 1;
        int[] lcs = new int[(n + 1) * w];
        for (int i = n - 1; i >= 0; i--) {
            for (int j = m - 1; j >= 0; j--) {
                lcs[i * w + j] = x[i] == y[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
            }
        }
        int i = 0;
        int j = 0;
        while (i < n || j < m) {
            if (i < n && j < m && x[i] == y[j]) {
                run(gone, come, out);
                i++;
                j++;
            } else if (j == m || i < n && lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) {
                gone.add(a.get(i++));
            } else {
                come.add(b.get(j++));
            }
        }
        run(gone, come, out);
        return out;
    }

    /** One run of gone and come blocks between kept ones: a pair of one kind is changed; a come block before its kind's pair is added. */
    private static void run(List<Block> gone, List<Block> come, List<Edit> out) {
        int g = 0;
        int c = 0;
        while (g < gone.size() || c < come.size()) {
            if (g < gone.size() && c < come.size() && gone.get(g).kind() == come.get(c).kind()) {
                out.add(new Edit(Change.CHANGED, gone.get(g++), come.get(c++)));
            } else if (c < come.size() && (g == gone.size() || laterOfKind(come, c, gone.get(g).kind()))) {
                out.add(new Edit(Change.ADDED, null, come.get(c++)));
            } else {
                out.add(new Edit(Change.REMOVED, gone.get(g++), null));
            }
        }
        gone.clear();
        come.clear();
    }

    private static boolean laterOfKind(List<Block> blocks, int from, Kind kind) {
        for (int k = from + 1; k < blocks.size(); k++) if (blocks.get(k).kind() == kind) return true;
        return false;
    }
}
