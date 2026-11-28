package req.excel;

import req.analysis.AnalysisService;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import req.baseline.ListChanges;
import req.baseline.ListChanges.Mark;
import req.baseline.ListChanges.RowChange;
import req.common.ApiException;
import req.link.OriginLabel;
import req.meta.FieldType;
import req.meta.ItemType;
import req.meta.LinkType;
import req.template.FieldDef;
import req.template.RichText;

/**
 * The export columns of a list: key to label and value, in the order and with the labels of the client's
 * {@code web/src/grid/columns.ts} {@code buildColumns} (every template field included, 업무-added ones too, since the
 * export names fields by key). Labels are computed here, never taken from the request.
 */
final class ExportColumns {

    /** One chunk's value for a cell: a String, a Number, a LocalDate, or null for blank. */
    interface Value {
        Object of(Chunk c, ItemData item, int rowNum);
    }

    /** {@code fieldType} is the template field type of a {@code fields.*} column, otherwise null. */
    record Column(String key, String label, FieldType fieldType, Value value) {}

    /** Code and name headers where "<type label>ID / <type label>명" would read badly (columns.ts CODE_NAME_LABELS). */
    private static final Map<ItemType, String[]> CODE_NAME = Map.of(
            ItemType.GOAL, new String[] {"과제ID", "과제명"},
            ItemType.BIZ_REQ, new String[] {"요구사항ID", "요구사항명"},
            ItemType.BA_REQ, new String[] {"요구사항ID", "요구사항명"},
            ItemType.IT_REQ, new String[] {"요건ID", "요건명"},
            ItemType.SCREEN_IO, new String[] {"항목ID", "항목명"},
            ItemType.PROCESS, new String[] {"프로세스ID", "프로세스명"},
            ItemType.PROGRAM_IO, new String[] {"항목ID", "항목명"},
            ItemType.TABLE, new String[] {"테이블 물리명", "테이블 논리명"},
            ItemType.TABLE_COLUMN, new String[] {"컬럼 물리명", "컬럼 논리명"},
            ItemType.UNIT_TEST, new String[] {"케이스ID", "케이스명"});

    private ExportColumns() {}

    private static String[] codeName(ItemType t) {
        String[] s = CODE_NAME.get(t);
        return s != null ? s : new String[] {t.label() + "ID", t.label() + "명"};
    }

    /** Every column the list can show, by key. {@code hasStatuses}: the type's template has statuses. */
    static Map<String, Column> available(ItemType type, Collection<FieldDef> fields, boolean hasStatuses) {
        Map<String, Column> cols = new LinkedHashMap<>();
        String[] cn = codeName(type);
        add(cols, "rowNum", "#", (c, it, n) -> n);
        add(cols, "code", cn[0], (c, it, n) -> it.code());
        add(cols, "name", cn[1], (c, it, n) -> it.name());
        if (type.kind() == ItemType.Kind.CHILD && type.parent() != null) {
            add(cols, "parent", codeName(type.parent())[0], (c, it, n) -> it.parentCode());
        }
        add(cols, "biz", "업무", (c, it, n) -> it.bizName());
        add(cols, "system", "현행 시스템", (c, it, n) -> it.systemName());
        if (type.kind() != ItemType.Kind.REQUIREMENT) {
            add(cols, "originLabel", "구분", (c, it, n) -> OriginLabel.of(type, it.origin(), c.reqItemLinks(it.id())));
        }
        add(cols, "owner", "담당자", (c, it, n) -> it.ownerName());
        if (hasStatuses) add(cols, "status", "상태", (c, it, n) -> it.status());
        for (FieldDef f : fields) cols.putIfAbsent("fields." + f.key(), new Column("fields." + f.key(), f.label(), f.type(), fieldValue(f)));
        for (LinkType lt : LinkType.values()) {
            boolean out = lt.allowedPairs().stream().anyMatch(p -> p.from() == type);
            boolean in = lt.allowedPairs().stream().anyMatch(p -> p.to() == type);
            if (lt.lateral() && out && in) {
                add(cols, "link:" + lt.name() + ":out", lt.forwardLabel(), links(lt, null));
                continue;
            }
            if (out) add(cols, "link:" + lt.name() + ":out", lt.forwardLabel(), links(lt, Boolean.TRUE));
            if (in) add(cols, "link:" + lt.name() + ":in", lt.reverseLabel(), links(lt, Boolean.FALSE));
        }
        add(cols, "count:attachments", "첨부", (c, it, n) -> String.join(", ", c.files(it.id())));
        add(cols, "count:comments", "댓글", (c, it, n) -> {
            int open = c.openThreads(it.id());
            return open == 0 ? null : (Object) open;
        });
        add(cols, "count:impact", "영향", (c, it, n) -> String.join(", ", c.impactSources(it.id())));
        if (AnalysisService.marks(type)) {
            add(cols, "count:ai", "AI 검토 전", (c, it, n) -> c.unreviewed(it.id()) ? (Object) 1 : null);
            add(cols, "count:proposals", "제안", (c, it, n) -> {
                int k = c.proposals(it.id());
                return k == 0 ? null : (Object) k;
            });
        }
        return cols;
    }

    /** The requested columns in order; an unknown key is 400 INVALID_COLUMN. */
    static List<Column> resolve(Map<String, Column> available, List<String> keys) {
        if (keys.isEmpty()) throw invalid("내보낼 열이 없습니다.");
        List<Column> out = new ArrayList<>();
        for (String k : new java.util.LinkedHashSet<>(keys)) {
            Column c = available.get(k);
            if (c == null) throw invalid("내보낼 수 없는 열입니다: " + k);
            out.add(c);
        }
        return out;
    }

    /**
     * The two columns of a list compared with another point (web/src/baseline/changes.ts): 비교 (추가, 삭제, 변경) and
     * 바뀐 곳 (the labels of the changed cells, then 문서, 그림, the child rows and the links that changed, each with a count).
     */
    static void addChanges(Map<String, Column> cols, ItemType type, ListChanges changes) {
        Map<Long, RowChange> byId = new HashMap<>();
        for (RowChange r : changes.rows()) byId.put(r.id(), r);
        Map<String, String> labels = new HashMap<>();
        cols.forEach((k, c) -> labels.put(k, c.label()));
        add(cols, "change:mark", "비교", (c, it, n) -> {
            RowChange r = byId.get(it.id());
            return r == null ? null : MARKS.get(r.mark());
        });
        add(cols, "change:cells", "바뀐 곳", (c, it, n) -> {
            RowChange r = byId.get(it.id());
            if (r == null) return null;
            List<String> what = new ArrayList<>();
            for (String k : r.cells()) what.add(labels.getOrDefault(k.equals("origin") ? "originLabel" : k, k));
            if (r.document()) what.add("문서");
            if (r.drawing()) what.add("그림");
            if (r.children() > 0) what.add(type.child().label() + " " + r.children() + "건");
            if (r.links() > 0) what.add("연결 " + r.links() + "건");
            return what.isEmpty() ? null : String.join(", ", what);
        });
    }

    private static final Map<Mark, String> MARKS = Map.of(Mark.ADDED, "추가", Mark.REMOVED, "삭제", Mark.CHANGED, "변경", Mark.OUTSIDE, "기준선 밖");

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_COLUMN", message);
    }

    private static void add(Map<String, Column> cols, String key, String label, Value v) {
        cols.put(key, new Column(key, label, null, v));
    }

    /** {@code outgoing}: true = this item is the from end, false = the to end, null = both (an undirected link). */
    private static Value links(LinkType lt, Boolean outgoing) {
        return (c, it, n) -> {
            List<String> codes = c.linked(it.id(), lt, outgoing);
            return codes.isEmpty() ? null : String.join(", ", codes);
        };
    }

    private static Value fieldValue(FieldDef f) {
        return (c, it, n) -> {
            Object v = it.fields().get(f.key());
            if (v == null) return null;
            return switch (f.type()) {
                case NUMBER -> v instanceof Number ? v : v.toString();
                case DATE -> date(v.toString());
                case BOOLEAN -> Boolean.TRUE.equals(v) ? "Y" : null;
                case MULTI_SELECT -> v instanceof Collection<?> col ? String.join(", ", col.stream().map(String::valueOf).toList()) : v.toString();
                case USER -> v instanceof Number num ? c.userName(num.longValue()) : null;
                case ITEM_REF -> v instanceof Number num ? c.itemCode(num.longValue()) : null;
                case TEXT, LONG_TEXT, SELECT -> v.toString();
                case RICH_TEXT -> RichText.textOf(v);
            };
        };
    }

    private static Object date(String s) {
        try {
            return LocalDate.parse(s);
        } catch (RuntimeException e) {
            return s;
        }
    }
}
