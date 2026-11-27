package req.item;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BiFunction;
import java.util.stream.Collectors;
import req.change.Summary;
import req.change.Summary.Line;
import req.item.FieldAddress.Core;
import req.item.ItemRepository.HistoryRow;
import req.meta.FieldType;
import req.meta.ItemType;
import req.template.FieldDef;
import req.template.ResolvedTemplate;

/**
 * What one batch did to each item, as {@link Summary} lines: a content edit names its field and the values before and
 * after ("길이: 없음 → 20"), a child's names the child first ("C0 길이: …"), a delete says so ("C3 삭제"). Values a
 * line cannot show in a few words (rich text, a person, an item) say only that the field changed.
 */
final class Summaries {

    /** Longer text is cut to this many characters and "…". */
    static final int VALUE_CHARS = 30;
    static final String NONE = "없음";

    private Summaries() {}

    /** By item id: the lines of its content edits and its delete, in the order the batch wrote them. */
    static Map<Long, Summary> of(Collection<HistoryRow> history, Map<Long, ItemRow> rows, BiFunction<ItemType, Long, ResolvedTemplate> templates) {
        Map<Long, List<Line>> lines = new LinkedHashMap<>();
        Map<String, Map<String, FieldDef>> fields = new HashMap<>();
        for (HistoryRow h : history) {
            ItemRow r = rows.get(h.itemId());
            if (r == null) continue;
            String who = r.parentId == null ? "" : r.code + " ";
            switch (h.op()) {
                case "UPDATE" -> {
                    FieldAddress a = FieldAddress.parse(h.field());
                    if (a == null || a.changeKind() != FieldAddress.ChangeKind.CONTENT) continue;
                    FieldDef def = a.isField() ? fields.computeIfAbsent(r.type + ":" + r.bizId, k -> byKey(templates.apply(r.type, r.bizId))).get(a.key()) : null;
                    String label = a.isField() ? (def == null ? a.key() : def.label()) : a.core() == Core.CODE ? "코드" : "이름";
                    FieldType type = def == null ? FieldType.TEXT : def.type();
                    String key = r.id + ":" + h.field();
                    Line line = shows(type) ? changed(key, who + label, h.oldValue(), h.newValue()) : Line.of(key, who + label + " 바뀜");
                    lines.computeIfAbsent(r.id, k -> new ArrayList<>()).add(line);
                }
                case "DELETE" -> lines.computeIfAbsent(r.id, k -> new ArrayList<>()).add(Line.of(r.id + ":deleted", who + "삭제"));
                default -> { }
            }
        }
        Map<Long, Summary> out = new LinkedHashMap<>();
        lines.forEach((id, l) -> out.put(id, Summary.of(l)));
        return out;
    }

    private static Map<String, FieldDef> byKey(ResolvedTemplate t) {
        Map<String, FieldDef> out = new HashMap<>();
        if (t != null) for (FieldDef f : t.fields()) out.put(f.key(), f);
        return out;
    }

    /** A type whose value reads in a few words. */
    private static boolean shows(FieldType type) {
        return switch (type) {
            case RICH_TEXT, USER, ITEM_REF -> false;
            default -> true;
        };
    }

    /**
     * A line for a value that changed. Values that read the same cut to {@value #VALUE_CHARS} characters show the part
     * around the change instead ("…날짜별로 저장한다." → "…날짜별로 저장한다. 음수 금액은 0으로 둔다."); values that read
     * the same whole (only spaces changed) say only that the field changed.
     */
    static Line changed(String key, String what, Object before, Object after) {
        String from = value(before);
        String to = value(after);
        if (!from.equals(to)) return new Line(key, what, from, to, null);
        String a = whole(before);
        String b = whole(after);
        if (a.equals(b)) return Line.of(key, what + " 바뀜");
        int p = 0;
        while (p < a.length() && p < b.length() && a.charAt(p) == b.charAt(p)) p++;
        int q = 0;
        while (q < a.length() - p && q < b.length() - p && a.charAt(a.length() - 1 - q) == b.charAt(b.length() - 1 - q)) q++;
        int start = Math.max(0, p - CONTEXT_CHARS);
        int word = a.lastIndexOf(' ', start - 1);
        if (start > 0 && a.charAt(start - 1) != ' ' && word >= 0 && start - word <= CONTEXT_CHARS) start = word + 1;
        from = around(a, start, a.length() - q);
        to = around(b, start, b.length() - q);
        return from.equals(to) ? Line.of(key, what + " 바뀜") : new Line(key, what, from, to, null);
    }

    /** Characters a long value shows before its change. */
    private static final int CONTEXT_CHARS = 10;

    /** {@code s} from {@code start} to {@code end}, cut like {@link #value}, with "…" where it leaves text out. */
    private static String around(String s, int start, int end) {
        String mid = s.substring(start, end);
        String cut = mid.length() > VALUE_CHARS - 1 ? mid.substring(0, VALUE_CHARS - 1) + "…" : mid + (end < s.length() ? "…" : "");
        return (start > 0 ? "…" : "") + cut;
    }

    /** A stored value as a line shows it: "없음" for none, 예/아니오, numbers without trailing zeros, long text cut. */
    static String value(Object v) {
        String s = whole(v);
        if (s.isEmpty()) return NONE;
        return s.length() > VALUE_CHARS ? s.substring(0, VALUE_CHARS - 1) + "…" : s;
    }

    /** A stored value as text, its spaces folded; empty for none. */
    private static String whole(Object v) {
        String s = switch (v) {
            case null -> "";
            case Boolean b -> b ? "예" : "아니오";
            case BigDecimal d -> d.stripTrailingZeros().toPlainString();
            case Double d -> BigDecimal.valueOf(d).stripTrailingZeros().toPlainString();
            case Collection<?> c -> c.stream().map(String::valueOf).collect(Collectors.joining(", "));
            default -> String.valueOf(v);
        };
        return s.strip().replaceAll("\\s+", " ");
    }
}
