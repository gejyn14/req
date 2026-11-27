package req.template;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import tools.jackson.databind.json.JsonMapper;

/**
 * The rules of a RICH_TEXT value, {@code {"doc": <ProseMirror JSON>, "text": <plain projection>}}: the nodes, marks and
 * attributes a doc may hold (those the web editor makes, web/src/richtext/extensions.ts), its size, and its text. A doc
 * with anything else is refused, never cleaned. The text is always derived here: grid cells, search, export and history
 * read it, so a client's own is never kept.
 */
public final class RichText {

    /**
     * The largest doc, as JSON. A page of Korean text is about 10 KB as a doc, so this is some 25 pages, far more than a
     * requirement body; images are references, not bytes. Every list load carries each item's doc, so one body at the
     * limit costs every viewer of its list that much.
     */
    public static final int MAX_BYTES = 256 * 1024;

    private static final JsonMapper JSON = JsonMapper.shared();
    private static final Pattern IMAGE_SRC = Pattern.compile("attachment:([1-9][0-9]{0,17})");
    private static final Pattern LANGUAGE = Pattern.compile("[A-Za-z0-9_+#.-]{1,40}");
    private static final Pattern REL = Pattern.compile("[a-z ]{0,64}");
    private static final Pattern WEB_OR_MAIL = Pattern.compile("(?i)(https?://|mailto:).+");
    private static final Pattern CONTROL = Pattern.compile("[\\x00-\\x1F\\x7F]");

    private static final Set<String> BLOCK = Set.of("paragraph", "heading", "codeBlock", "blockquote", "bulletList", "orderedList",
            "horizontalRule", "table", "image");
    private static final Set<String> INLINE = Set.of("text", "hardBreak", "itemMention", "userMention");
    private static final Set<String> LEAF = Set.of();
    /**
     * Blocks only a co-edited document holds: {@code screenIo} is the live view of a 화면's IO 항목. It names the 화면
     * (null: the document's own) and never holds rows, so a document never keeps a copy that goes stale.
     * {@code screenDrawing} shows the drawing kept in the same document's Y.Doc beside its text: it names nothing.
     */
    private static final Set<String> DOCUMENT_BLOCKS = Set.of("screenIo", "screenDrawing");

    /** A chip: the item's or the person's id, and what the writer saw, which only the text reads. */
    private static final Map<String, Predicate<Object>> CHIP = Map.of("id", n -> whole(n, 1, Long.MAX_VALUE),
            "label", v -> v == null || v instanceof String s && s.length() <= 200 && !CONTROL.matcher(s).find());
    /** A chip's node type and the character its text starts with. */
    private static final Map<String, String> CHIPS = Map.of("itemMention", "#", "userMention", "@");

    /** What a node may contain and which attributes it may carry; an absent attribute takes the editor's default. */
    private record Rule(Set<String> children, Map<String, Predicate<Object>> attrs) {}

    private static final Map<String, Predicate<Object>> CELL = Map.of(
            "colspan", n -> whole(n, 1, 1000), "rowspan", n -> whole(n, 1, 1000),
            "colwidth", v -> v == null || v instanceof List<?> l && l.size() <= 1000 && l.stream().allMatch(n -> whole(n, 0, 100_000)),
            "align", v -> v == null || v.equals("left") || v.equals("center") || v.equals("right"));

    private static final Map<String, Rule> NODES = Map.ofEntries(
            Map.entry("doc", new Rule(BLOCK, Map.of())),
            Map.entry("paragraph", new Rule(INLINE, Map.of())),
            Map.entry("heading", new Rule(INLINE, Map.of("level", n -> whole(n, 1, 3)))),
            Map.entry("codeBlock", new Rule(Set.of("text"), Map.of("language", v -> v == null || v instanceof String s && LANGUAGE.matcher(s).matches()))),
            Map.entry("blockquote", new Rule(BLOCK, Map.of())),
            Map.entry("bulletList", new Rule(Set.of("listItem"), Map.of())),
            Map.entry("orderedList", new Rule(Set.of("listItem"), Map.of("start", n -> whole(n, 0, 1_000_000),
                    "type", v -> v == null || List.of("1", "a", "A", "i", "I").contains(v)))),
            Map.entry("listItem", new Rule(BLOCK, Map.of())),
            Map.entry("table", new Rule(Set.of("tableRow"), Map.of())),
            Map.entry("tableRow", new Rule(Set.of("tableCell", "tableHeader"), Map.of())),
            Map.entry("tableCell", new Rule(BLOCK, CELL)),
            Map.entry("tableHeader", new Rule(BLOCK, CELL)),
            Map.entry("horizontalRule", new Rule(LEAF, Map.of())),
            Map.entry("hardBreak", new Rule(LEAF, Map.of())),
            Map.entry("image", new Rule(LEAF, Map.of("alt", RichText::shortText, "title", RichText::shortText,
                    "width", RichText::size, "height", RichText::size))),
            Map.entry("itemMention", new Rule(LEAF, CHIP)),
            Map.entry("userMention", new Rule(LEAF, CHIP)),
            Map.entry("screenIo", new Rule(LEAF, Map.of("screen", v -> v == null || whole(v, 1, Long.MAX_VALUE)))),
            Map.entry("screenDrawing", new Rule(LEAF, Map.of())),
            Map.entry("text", new Rule(LEAF, Map.of())));

    private static final Map<String, Map<String, Predicate<Object>>> MARKS = Map.of(
            "bold", Map.of(), "italic", Map.of(), "underline", Map.of(), "strike", Map.of(), "code", Map.of(),
            "link", Map.of("target", v -> v == null || v.equals("_blank"), "rel", v -> v == null || v instanceof String s && REL.matcher(s).matches(),
                    "class", v -> v == null, "title", RichText::shortText));

    /** Nodes that hold no text yet make a doc more than blank. */
    private static final Set<String> BLANK_NODES = Set.of("doc", "paragraph", "text", "hardBreak");

    private RichText() {}

    /**
     * The canonical value of raw input: a stored-shape object ({@code {doc, text?}}, the text ignored) is checked against
     * the rules; anything else is plain text, one paragraph per line. Blank is null.
     */
    static Map<String, Object> coerce(Object raw) {
        if (raw instanceof Map<?, ?> m) {
            if (!(m.get("doc") instanceof Map<?, ?> doc)) throw invalid("본문은 {doc} 형식이어야 합니다.");
            Map<String, Object> clean = node(doc, null, false);
            return blank(clean) ? null : value(clean);
        }
        String s = FieldCoercer.text(raw);
        return s == null ? null : fromPlain(s);
    }

    /** Plain text as a value: a paragraph per line, whose text reads back the same. */
    public static Map<String, Object> fromPlain(String s) {
        List<Object> blocks = new ArrayList<>();
        for (String line : s.split("\n", -1)) {
            Map<String, Object> p = new LinkedHashMap<>();
            p.put("type", "paragraph");
            if (!line.isEmpty()) p.put("content", List.of(textNode(line)));
            blocks.add(p);
        }
        Map<String, Object> doc = new LinkedHashMap<>();
        doc.put("type", "doc");
        doc.put("content", blocks);
        return value(doc);
    }

    /**
     * The largest readable copy of a co-edited document (req.doc), as JSON. A 화면설계서 runs to many pages, and the copy
     * is read one item at a time, never with a list.
     */
    public static final int DOCUMENT_MAX_BYTES = 4 * 1024 * 1024;

    /**
     * A co-edited document's ProseMirror JSON (the nodes of a rich field and the {@link #DOCUMENT_BLOCKS}) as a value
     * {@code {doc, text}}, or refused like a field value. A blank document is a value too: it was emptied on purpose.
     */
    public static Map<String, Object> document(Object rawDoc) {
        if (!(rawDoc instanceof Map<?, ?> doc)) throw invalid("문서는 {doc} 형식이어야 합니다.");
        Map<String, Object> clean = node(doc, null, true);
        if (JSON.writeValueAsBytes(clean).length > DOCUMENT_MAX_BYTES) {
            throw new FieldValueException("RICH_TEXT_TOO_LARGE", "문서가 너무 깁니다. " + DOCUMENT_MAX_BYTES / 1024 / 1024 + "MB까지 쓸 수 있습니다.");
        }
        Map<String, Object> v = new LinkedHashMap<>();
        v.put("doc", clean);
        v.put("text", text(clean));
        return v;
    }

    /** The text of a stored value: a rich value's projection, an older plain value as it is, otherwise null. */
    public static String textOf(Object value) {
        if (value instanceof String s) return s;
        return value instanceof Map<?, ?> m && m.get("text") instanceof String t ? t : null;
    }

    /** A stored rich value ({@code {doc, text}}), not plain text or another type's value. */
    public static boolean isRich(Object value) {
        return value instanceof Map<?, ?> m && m.get("doc") instanceof Map;
    }

    /** The items and the people a value's chips name, each once, in the order they first appear. */
    public record Mentioned(Set<Long> items, Set<Long> users) {}

    /** Of a stored value (a checked doc); plain text and anything else name no one. */
    public static Mentioned mentions(Object value) {
        Set<Long> items = new LinkedHashSet<>();
        Set<Long> users = new LinkedHashSet<>();
        if (value instanceof Map<?, ?> m && m.get("doc") instanceof Map<?, ?> doc) chips(doc, items, users);
        return new Mentioned(items, users);
    }

    /** The attachment ids the images of a stored value show. */
    public static Set<Long> attachmentIds(Object value) {
        Set<Long> out = new LinkedHashSet<>();
        if (value instanceof Map<?, ?> m && m.get("doc") instanceof Map<?, ?> doc) images(doc, out);
        return out;
    }

    // ---- the value

    private static Map<String, Object> value(Map<String, Object> doc) {
        if (JSON.writeValueAsBytes(doc).length > MAX_BYTES) {
            throw new FieldValueException("RICH_TEXT_TOO_LARGE", "본문이 너무 깁니다. " + MAX_BYTES / 1024 + "KB까지 쓸 수 있습니다.");
        }
        Map<String, Object> v = new LinkedHashMap<>();
        v.put("doc", doc);
        v.put("text", text(doc));
        return v;
    }

    private static boolean blank(Map<String, Object> doc) {
        return text(doc).isBlank() && onlyBlankNodes(doc);
    }

    private static boolean onlyBlankNodes(Map<?, ?> node) {
        if (!BLANK_NODES.contains(node.get("type"))) return false;
        for (Object c : children(node)) if (!onlyBlankNodes((Map<?, ?>) c)) return false;
        return true;
    }

    // ---- checking

    /** A checked copy of one node: only what the rules name, so nothing unchecked is stored. {@code document}: a co-edited one. */
    private static Map<String, Object> node(Map<?, ?> raw, String parent, boolean document) {
        if (!(raw.get("type") instanceof String type)) throw invalid("본문 요소에 type이 없습니다.");
        Rule rule = NODES.get(type);
        boolean documentBlock = DOCUMENT_BLOCKS.contains(type);
        if (rule == null || documentBlock && !document) throw new FieldValueException("RICH_TEXT_NODE", "본문에 쓸 수 없는 요소입니다: " + type);
        boolean placed = parent == null ? type.equals("doc")
                : documentBlock ? NODES.get(parent).children().equals(BLOCK) : NODES.get(parent).children().contains(type);
        if (!placed) {
            throw invalid("본문 구조가 올바르지 않습니다: " + (parent == null ? "맨 위" : parent) + " 안의 " + type);
        }
        Set<String> keys = type.equals("text") ? Set.of("type", "text", "marks") : Set.of("type", "attrs", "content");
        for (Object k : raw.keySet()) if (!keys.contains(k)) throw invalid("본문 요소 " + type + "에 쓸 수 없는 항목입니다: " + k);

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("type", type);
        if (raw.containsKey("attrs")) out.put("attrs", attrs(type, raw.get("attrs"), rule.attrs()));
        if (type.equals("image")) imageSrc(out);
        if (CHIPS.containsKey(type) && !(out.get("attrs") instanceof Map<?, ?> a && a.containsKey("id"))) {
            throw invalid("본문의 언급에 id가 없습니다.");
        }
        if (raw.containsKey("content")) {
            if (!(raw.get("content") instanceof List<?> content)) throw invalid("본문 요소 " + type + "의 content가 목록이 아닙니다.");
            if (!content.isEmpty() && rule.children().isEmpty()) throw invalid("본문 요소 " + type + "에는 내용을 넣을 수 없습니다.");
            List<Object> kids = new ArrayList<>();
            for (Object c : content) {
                if (!(c instanceof Map<?, ?> child)) throw invalid("본문 요소 " + type + "의 내용이 올바르지 않습니다.");
                kids.add(node(child, type, document));
            }
            out.put("content", kids);
        }
        if (type.equals("text")) {
            if (raw.containsKey("marks")) out.put("marks", marks(raw.get("marks")));
            if (!(raw.get("text") instanceof String s) || s.isEmpty()) throw invalid("본문의 글자 요소에 글자가 없습니다.");
            out.put("text", s);
        }
        return out;
    }

    private static Map<String, Object> attrs(String owner, Object raw, Map<String, Predicate<Object>> allowed) {
        if (!(raw instanceof Map<?, ?> m)) throw invalid("본문 요소 " + owner + "의 속성이 올바르지 않습니다.");
        Map<String, Object> out = new LinkedHashMap<>();
        for (Map.Entry<?, ?> e : m.entrySet()) {
            String key = String.valueOf(e.getKey());
            boolean known = owner.equals("image") && key.equals("src") || owner.equals("link") && key.equals("href");
            if (!known && !allowed.getOrDefault(key, v -> false).test(e.getValue())) {
                throw invalid("본문 요소 " + owner + "의 속성이 올바르지 않습니다: " + key);
            }
            out.put(key, e.getValue());
        }
        return out;
    }

    private static void imageSrc(Map<String, Object> image) {
        Object src = image.get("attrs") instanceof Map<?, ?> a ? a.get("src") : null;
        if (!(src instanceof String s) || !IMAGE_SRC.matcher(s).matches()) {
            throw new FieldValueException("RICH_TEXT_IMAGE", "본문 이미지는 항목에 첨부된 파일이어야 합니다.");
        }
    }

    private static List<Object> marks(Object raw) {
        if (!(raw instanceof List<?> list)) throw invalid("본문 글자의 서식이 목록이 아닙니다.");
        List<Object> out = new ArrayList<>();
        for (Object o : list) {
            if (!(o instanceof Map<?, ?> m) || !(m.get("type") instanceof String type)) throw invalid("본문 글자의 서식이 올바르지 않습니다.");
            Map<String, Predicate<Object>> allowed = MARKS.get(type);
            if (allowed == null) throw new FieldValueException("RICH_TEXT_MARK", "본문에 쓸 수 없는 서식입니다: " + type);
            for (Object k : m.keySet()) if (!k.equals("type") && !k.equals("attrs")) throw invalid("본문 서식 " + type + "에 쓸 수 없는 항목입니다: " + k);
            Map<String, Object> mark = new LinkedHashMap<>();
            mark.put("type", type);
            if (m.containsKey("attrs")) mark.put("attrs", attrs(type, m.get("attrs"), allowed));
            if (type.equals("link")) href(mark);
            out.add(mark);
        }
        return out;
    }

    /** A link goes to the web (http, https), to mail, or to a path inside this app; nothing else. */
    private static void href(Map<String, Object> link) {
        Object href = link.get("attrs") instanceof Map<?, ?> a ? a.get("href") : null;
        boolean ok = href instanceof String s && s.length() <= 2048 && !CONTROL.matcher(s).find()
                && (WEB_OR_MAIL.matcher(s).matches() || s.startsWith("/") && !s.startsWith("//") && !s.startsWith("/\\"));
        if (!ok) throw new FieldValueException("RICH_TEXT_LINK", "링크는 http, https, mailto 주소나 이 앱 안의 경로여야 합니다: " + href);
    }

    private static boolean whole(Object n, long min, long max) {
        return (n instanceof Integer || n instanceof Long) && ((Number) n).longValue() >= min && ((Number) n).longValue() <= max;
    }

    private static boolean shortText(Object v) {
        return v == null || v instanceof String s && s.length() <= 1000;
    }

    /** An image's width or height: a number, or the digits HTML gave it. */
    private static boolean size(Object v) {
        return v == null || v instanceof Number n && n.doubleValue() > 0 && n.doubleValue() <= 100_000
                || v instanceof String s && s.matches("[0-9]{1,6}");
    }

    private static FieldValueException invalid(String message) {
        return new FieldValueException("RICH_TEXT_INVALID", message);
    }

    // ---- reading a checked doc

    private static Map<String, Object> textNode(String s) {
        Map<String, Object> t = new LinkedHashMap<>();
        t.put("type", "text");
        t.put("text", s);
        return t;
    }

    private static Collection<?> children(Map<?, ?> node) {
        return node.get("content") instanceof List<?> l ? l : List.of();
    }

    /** Text nodes joined, a line per block, a table row's cells separated by a tab; blank lines at either end dropped. */
    static String text(Map<?, ?> doc) {
        List<String> lines = new ArrayList<>();
        lines(doc, lines);
        return String.join("\n", lines).strip();
    }

    private static void lines(Map<?, ?> node, List<String> out) {
        switch ((String) node.get("type")) {
            case "paragraph", "heading", "codeBlock" -> out.add(inline(node));
            case "horizontalRule", "image", "screenIo", "screenDrawing" -> { }
            case "table" -> {
                for (Object row : children(node)) {
                    List<String> cells = new ArrayList<>();
                    for (Object cell : children((Map<?, ?>) row)) {
                        List<String> inCell = new ArrayList<>();
                        lines((Map<?, ?>) cell, inCell);
                        cells.add(String.join(" ", inCell).replace('\n', ' '));
                    }
                    out.add(String.join("\t", cells));
                }
            }
            default -> {
                for (Object c : children(node)) lines((Map<?, ?>) c, out);
            }
        }
    }

    /** A block's text: its text nodes, a line break for each hard break, and each chip as #label or @label. */
    public static String inline(Map<?, ?> block) {
        StringBuilder sb = new StringBuilder();
        for (Object c : children(block)) {
            Map<?, ?> n = (Map<?, ?>) c;
            String type = (String) n.get("type");
            if ("text".equals(type)) sb.append(n.get("text"));
            else if ("hardBreak".equals(type)) sb.append('\n');
            else if (CHIPS.containsKey(type)) {
                sb.append(CHIPS.get(type));
                if (n.get("attrs") instanceof Map<?, ?> a && a.get("label") instanceof String label) sb.append(label);
            }
        }
        return sb.toString();
    }

    private static void chips(Map<?, ?> node, Set<Long> items, Set<Long> users) {
        if (node.get("type") instanceof String type && CHIPS.containsKey(type) && node.get("attrs") instanceof Map<?, ?> a
                && a.get("id") instanceof Number id) {
            (type.equals("itemMention") ? items : users).add(id.longValue());
        }
        for (Object c : children(node)) if (c instanceof Map<?, ?> child) chips(child, items, users);
    }

    private static void images(Map<?, ?> node, Set<Long> out) {
        if ("image".equals(node.get("type")) && node.get("attrs") instanceof Map<?, ?> a && a.get("src") instanceof String s) {
            var m = IMAGE_SRC.matcher(s);
            if (m.matches()) out.add(Long.parseLong(m.group(1)));
        }
        for (Object c : children(node)) if (c instanceof Map<?, ?> child) images(child, out);
    }
}
