package req.doc;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.json.JsonMapper;

/**
 * A ProseMirror document as one Yjs update (format v1) that fills the document's fragment, as y-tiptap's
 * {@code prosemirrorJSONToYXmlFragment} fills it: an element per node with its attributes that are not null, one
 * XmlText per run of text nodes, a mark as a format attribute around its text ({@code attrs}, or {} without any).
 * The server reads Yjs and never merges it; this is the one place it writes Yjs, for content it made itself (a 현행 분석
 * import). The document must be normalized by the editor's schema first (every attribute present), so the elements
 * carry the attributes an editor would give them.
 */
public final class YDocEncoder {

    private static final JsonMapper JSON = JsonMapper.shared();
    private static final int CONTENT_STRING = 4;
    private static final int CONTENT_FORMAT = 6;
    private static final int CONTENT_TYPE = 7;
    private static final int CONTENT_ANY = 8;
    private static final int XML_ELEMENT = 3;
    private static final int XML_TEXT = 6;

    /** Where an item is: under a root type by its key, or under the item {@code parentClock} of this client. */
    private record Parent(String root, long parentClock) {}

    private final long client;
    private final YProtocol.Writer structs = new YProtocol.Writer();
    private int count;
    private long clock;

    private YDocEncoder(long client) {
        this.client = client;
    }

    /** The update that puts {@code doc}'s content into the empty root fragment {@code fragment}, as client {@code client}. */
    public static byte[] fill(long client, String fragment, Map<?, ?> doc) {
        return replace(client, fragment, doc, Map.of());
    }

    /**
     * One update that deletes every struct of {@code deletes} (client to its clock ranges) and puts {@code doc}'s content
     * into the root fragment, as client {@code client}: a whole document replaced by one change.
     */
    public static byte[] replace(long client, String fragment, Map<?, ?> doc, Map<Long, Ranges> deletes) {
        YDocEncoder e = new YDocEncoder(client);
        e.children(new Parent(fragment, -1), doc.get("content"));
        YProtocol.Writer out = new YProtocol.Writer();
        if (e.count == 0) {
            out.varUint(0);
        } else {
            out.varUint(1).varUint(e.count).varUint(client).varUint(0).raw(e.structs.bytes());
        }
        List<Map.Entry<Long, Ranges>> deleting = deletes.entrySet().stream().filter(x -> !x.getValue().isEmpty()).toList();
        out.varUint(deleting.size());
        for (Map.Entry<Long, Ranges> d : deleting) {
            List<long[]> pairs = d.getValue().pairs();
            out.varUint(d.getKey()).varUint(pairs.size());
            for (long[] p : pairs) out.varUint(p[0]).varUint(p[1] - p[0]);
        }
        return out.bytes();
    }

    /** A node's children in order: each run of text nodes one XmlText, any other node an element. */
    private void children(Parent parent, Object content) {
        if (!(content instanceof List<?> nodes)) return;
        long left = -1;
        int i = 0;
        while (i < nodes.size()) {
            Map<?, ?> n = (Map<?, ?>) nodes.get(i);
            if ("text".equals(n.get("type"))) {
                List<Map<?, ?>> run = new ArrayList<>();
                while (i < nodes.size() && "text".equals(((Map<?, ?>) nodes.get(i)).get("type"))) run.add((Map<?, ?>) nodes.get(i++));
                long at = item(parent, left, CONTENT_TYPE, w -> w.varUint(XML_TEXT), 1);
                text(at, run);
                left = at;
            } else {
                String name = (String) n.get("type");
                long at = item(parent, left, CONTENT_TYPE, w -> w.varUint(XML_ELEMENT).varString(name), 1);
                children(new Parent(null, at), n.get("content"));
                if (n.get("attrs") instanceof Map<?, ?> attrs) {
                    attrs.forEach((k, v) -> {
                        if (v != null) attribute(at, (String) k, v);
                    });
                }
                left = at;
                i++;
            }
        }
    }

    /**
     * The runs of an XmlText, as Y.Text applyDelta inserts them at its end: each run's marks set before its string and
     * set back to none after it.
     */
    private void text(long textClock, List<Map<?, ?>> run) {
        Parent parent = new Parent(null, textClock);
        long left = -1;
        for (Map<?, ?> n : run) {
            Map<String, Object> marks = new LinkedHashMap<>();
            if (n.get("marks") instanceof List<?> ms) {
                for (Object o : ms) {
                    Map<?, ?> m = (Map<?, ?>) o;
                    marks.put((String) m.get("type"), m.get("attrs") instanceof Map<?, ?> a ? a : Map.of());
                }
            }
            for (Map.Entry<String, Object> m : marks.entrySet()) {
                String json = JSON.writeValueAsString(m.getValue());
                left = item(parent, left, CONTENT_FORMAT, w -> w.varString(m.getKey()).varString(json), 1);
            }
            String s = (String) n.get("text");
            if (s != null && !s.isEmpty()) left = item(parent, left, CONTENT_STRING, w -> w.varString(s), s.length()) + s.length() - 1;
            for (String key : marks.keySet()) left = item(parent, left, CONTENT_FORMAT, w -> w.varString(key).varString("null"), 1);
        }
    }

    private void attribute(long elementClock, String key, Object value) {
        int info = CONTENT_ANY | 0x20; // a map entry: parent and key written, no origins (the key's first value)
        long at = clock;
        structs.raw(new byte[] {(byte) info});
        structs.varUint(0).varUint(client).varUint(elementClock).varString(key);
        structs.varUint(1);
        any(structs, value, 0);
        count++;
        clock = at + 1;
    }

    /** Writes one item after {@code left} (a clock of this client; -1: the parent's first) and returns its clock. */
    private long item(Parent parent, long left, int content, java.util.function.Consumer<YProtocol.Writer> body, long length) {
        long at = clock;
        int info = content | (left >= 0 ? 0x80 : 0);
        structs.raw(new byte[] {(byte) info});
        if (left >= 0) {
            structs.varUint(client).varUint(left);
        } else if (parent.root() != null) {
            structs.varUint(1).varString(parent.root());
        } else {
            structs.varUint(0).varUint(client).varUint(parent.parentClock());
        }
        body.accept(structs);
        count++;
        clock = at + length;
        return at;
    }

    /** lib0 writeAny. */
    static void any(YProtocol.Writer w, Object v, int depth) {
        if (depth > 100) throw new IllegalArgumentException("value nested too deep");
        switch (v) {
            case null -> w.raw(new byte[] {126});
            case String s -> {
                w.raw(new byte[] {119});
                w.varString(s);
            }
            case Boolean b -> w.raw(new byte[] {(byte) (b ? 120 : 121)});
            case Number n -> number(w, n);
            case List<?> l -> {
                w.raw(new byte[] {117});
                w.varUint(l.size());
                for (Object o : l) any(w, o, depth + 1);
            }
            case Map<?, ?> m -> {
                w.raw(new byte[] {118});
                w.varUint(m.size());
                for (Map.Entry<?, ?> e : m.entrySet()) {
                    w.varString(String.valueOf(e.getKey()));
                    any(w, e.getValue(), depth + 1);
                }
            }
            default -> throw new IllegalArgumentException("not a JSON value: " + v.getClass().getSimpleName());
        }
    }

    private static void number(YProtocol.Writer w, Number n) {
        double d = n.doubleValue();
        if (d == Math.rint(d) && !Double.isInfinite(d) && Math.abs(d) <= 0x7fffffff) {
            long v = (long) d;
            boolean negative = v < 0;
            long abs = Math.abs(v);
            w.raw(new byte[] {125, (byte) ((abs > 0x3f ? 0x80 : 0) | (negative ? 0x40 : 0) | (abs & 0x3f))});
            abs >>>= 6;
            while (abs > 0) {
                w.raw(new byte[] {(byte) ((abs > 0x7f ? 0x80 : 0) | (abs & 0x7f))});
                abs >>>= 7;
            }
            return;
        }
        if ((double) (float) d == d) {
            int bits = Float.floatToIntBits((float) d);
            w.raw(new byte[] {124, (byte) (bits >>> 24), (byte) (bits >>> 16), (byte) (bits >>> 8), (byte) bits});
            return;
        }
        long bits = Double.doubleToLongBits(d);
        byte[] b = new byte[9];
        b[0] = 123;
        for (int i = 0; i < 8; i++) b[1 + i] = (byte) (bits >>> (56 - 8 * i));
        w.raw(b);
    }
}
