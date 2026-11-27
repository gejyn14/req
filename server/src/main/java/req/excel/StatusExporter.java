package req.excel;

import java.io.IOException;
import java.io.OutputStream;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.BiFunction;
import java.util.function.Predicate;
import org.dhatim.fastexcel.Workbook;
import org.dhatim.fastexcel.Worksheet;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.util.DisconnectedClientHelper;
import req.common.ApiException;
import req.matrix.Gap;
import req.meta.ItemType;
import req.project.BizView;
import req.project.ProjectService;
import req.project.SystemView;
import req.status.SeoulWeek;
import req.status.StatusNumbers;
import req.status.StatusRules;
import req.status.StatusService;
import req.status.StatusService.Scope;
import req.status.StatusView;
import req.status.StatusView.DocCount;
import req.status.StatusView.Place;
import req.status.StatusView.Then;
import req.template.TemplateService.BizFields;
import req.template.TemplateService.RequiredRule;

/**
 * The 현황 as one xlsx, one sheet per table: 현업 요구사항, BA 요구사항, 문서화, 누락 점검 and 주별 추이. Every count is a number
 * cell and every rate a number formatted as a percent, so the sheets add up and chart as they are; the first row says what
 * was counted and when, and under each table is how it counts. The 주간 보고's 요약 writes the same tables ({@link #tables}).
 * Set beside a 비교 기준, every number of every table but the trend becomes three: 지금, the point's own, and 증감; where
 * the point kept no record of a row, its cell says 기록 없음, never 0.
 */
@Service
public class StatusExporter {

    private static final Logger log = LoggerFactory.getLogger(StatusExporter.class);
    private static final DateTimeFormatter AT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(SeoulWeek.SEOUL);
    private static final int TREND_WEEKS = 8;
    private static final String HEAD_FILL = "EEF2F6";
    static final String NO_RECORD = "기록 없음";

    /** What a request resolves to before any byte is written. */
    record Plan(String fileName, String title, StatusView view) {}

    /** A column group under one label (a 산출물 type, a 누락 점검 list); null label: a table of one header row. */
    record Group(String label, List<String> columns) {}

    /**
     * One row: an 업무, 합계 or a week. A value is an Integer count, a Double rate, a {@link Delta}, {@link #NO_RECORD}, or
     * null for none.
     */
    record Line(String name, List<Object> values, boolean total) {}

    /** 증감: now less then, of a count (Integer) or a rate (Double), written with its sign. */
    record Delta(Number value) {}

    /** One table as the workbook writes it; {@code compared}: the point's label when each column is 지금, it and 증감. */
    record Table(String name, String first, List<Group> groups, List<Line> lines, List<String> notes, String compared) {

        int span() {
            return compared == null ? 1 : 3;
        }

        int width() {
            return 1 + span() * groups.stream().mapToInt(g -> g.columns().size()).sum();
        }

        boolean twoRows() {
            return groups.stream().anyMatch(g -> g.label() != null);
        }

        int headerRows() {
            return (twoRows() ? 2 : 1) + (compared == null ? 0 : 1);
        }
    }

    private final StatusService status;
    private final ProjectService projects;
    private final ExportRepository exports;

    StatusExporter(StatusService status, ProjectService projects, ExportRepository exports) {
        this.status = status;
        this.projects = projects;
        this.exports = exports;
    }

    /** Reads the 현황 and the record it is set beside; throws the 400/404 a stream could no longer report. */
    Plan plan(long projectId, List<Long> bizIds, Long systemId, String compare) {
        String project = exports.projectName(projectId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "프로젝트를 찾을 수 없습니다."));
        Scope scope = status.scope(projectId, bizIds, systemId);
        StatusView view = status.status(projectId, scope, TREND_WEEKS, status.comparePoint(compare));
        String title = "현황 · " + conditions(projectId, scope) + " · " + AT.format(view.at()) + " 기준";
        Then then = view.then();
        if (then != null) title += " · 비교 기준 " + then.label() + (then.takenAt() == null ? "" : " (" + then.day() + " 기록)");
        String day = LocalDate.ofInstant(view.at(), SeoulWeek.SEOUL).format(DateTimeFormatter.BASIC_ISO_DATE);
        return new Plan(XlsxExporter.fileSafe(project) + "_현황_" + day + ".xlsx", title, view);
    }

    /** The scope in words: "업무 전체", or the chosen 업무 by name, and the 현행 시스템 when one is chosen. */
    String conditions(long projectId, Scope scope) {
        List<String> names = new ArrayList<>();
        for (BizView b : projects.biz(projectId)) if (scope.bizIds().contains(b.id())) names.add(b.name());
        String out = names.isEmpty() ? "업무 전체" : "업무 " + String.join(", ", names);
        if (scope.systemId() != null) {
            for (SystemView s : projects.systems(projectId)) if (s.id() == scope.systemId()) out += " · 현행 시스템 " + s.name();
        }
        return out;
    }

    /** Streams the workbook; a failure after the first bytes is logged and rethrown, as in {@link XlsxExporter}. */
    void write(OutputStream out, Plan plan) throws IOException {
        try {
            Workbook wb = new Workbook(out, "req", null);
            for (Table t : tables(plan.view())) {
                Worksheet ws = wb.newWorksheet(t.name());
                ws.inlineString(0, 0, XlsxExporter.clean(plan.title()));
                ws.style(0, 0).bold().set();
                write(ws, 1, t);
                widths(ws, t.width());
                ws.freezePane(1, 1 + t.headerRows());
                ws.finish();
            }
            wb.finish();
            out.flush();
        } catch (IOException e) {
            if (DisconnectedClientHelper.isClientDisconnectedException(e)) log.info("status export cancelled by the client");
            else log.warn("status export aborted: {}", e.toString());
            throw e;
        } catch (RuntimeException | Error e) {
            log.error("status export failed", e);
            throw e;
        }
    }

    static void widths(Worksheet ws, int columns) {
        ws.width(0, 18);
        for (int c = 1; c < columns; c++) ws.width(c, 11);
    }

    /**
     * One table from {@code row}: its header (the groups' labels, the columns, then 지금, the point and 증감 under each
     * when compared), its lines and its notes; returns the first row after it.
     */
    static int write(Worksheet ws, int row, Table t) {
        int width = t.width();
        int span = t.span();
        int head = t.headerRows();
        ws.inlineString(row, 0, t.first());
        int r = row;
        if (t.twoRows()) {
            int c = 1;
            for (Group g : t.groups()) {
                int w = g.columns().size() * span;
                if (g.label() != null) ws.inlineString(r, c, XlsxExporter.clean(g.label()));
                if (w > 1) ws.range(r, c, r, c + w - 1).merge();
                c += w;
            }
            r++;
        }
        int c = 1;
        for (Group g : t.groups()) {
            for (String col : g.columns()) {
                ws.inlineString(r, c, col);
                if (span > 1) {
                    ws.range(r, c, r, c + span - 1).merge();
                    ws.inlineString(r + 1, c, "지금");
                    ws.inlineString(r + 1, c + 1, XlsxExporter.clean(t.compared()));
                    ws.inlineString(r + 1, c + 2, "증감");
                }
                c += span;
            }
        }
        if (head > 1) ws.range(row, 0, row + head - 1, 0).merge();
        var style = ws.range(row, 0, row + head - 1, width - 1).style().bold().fillColor(HEAD_FILL);
        (head > 1 ? style.horizontalAlignment("center") : style).set();
        row += head;
        for (Line l : t.lines()) {
            ws.inlineString(row, 0, XlsxExporter.clean(l.name()));
            if (l.total()) ws.style(row, 0).bold().set();
            for (int i = 0; i < l.values().size(); i++) {
                Object v = l.values().get(i);
                String format = null;
                if (v instanceof Delta d) {
                    v = d.value();
                    format = v instanceof Double ? "+0%;-0%;0%" : "+0;-0;0";
                } else if (v instanceof Double) {
                    format = "0%";
                }
                if (v instanceof Number n) ws.value(row, i + 1, n);
                else if (v instanceof String s) ws.inlineString(row, i + 1, s);
                else continue;
                if (format == null && !l.total()) continue;
                var s = ws.style(row, i + 1);
                if (format != null) s = s.format(format);
                if (l.total()) s = s.bold();
                s.set();
            }
            row++;
        }
        for (String n : t.notes()) ws.inlineString(row++, 0, XlsxExporter.clean(n));
        return row;
    }

    /** The 현황's tables in the page's order, each set beside the view's 비교 기준 when it has one. */
    static List<Table> tables(StatusView v) {
        StatusNumbers now = new StatusNumbers(v.statuses(), v.gaps(), v.notApplicable(), v.documents(), v.reviews());
        List<Table> out = new ArrayList<>();
        out.add(requirements(v, now, ItemType.BIZ_REQ, false));
        out.add(requirements(v, now, ItemType.BA_REQ, true));
        out.add(requirements(v, now, ItemType.IT_REQ, false));
        out.add(documents(v, now));
        out.add(gaps(v, now));
        out.add(trend(v));
        return out;
    }

    /**
     * The table of each row's {@code values}: as they are now, or, set beside a point, each one now, then and 증감. A row
     * the point's record does not hold is 기록 없음 then; so is 합계 when one of its rows is.
     */
    private static Table table(StatusView v, StatusNumbers now, String name, List<Group> groups, BiFunction<Place, StatusNumbers, List<Object>> values,
            List<String> notes) {
        Then then = v.then();
        List<Line> lines = new ArrayList<>();
        for (Place row : rows(v)) {
            List<Object> current = values.apply(row, now);
            if (then == null) {
                lines.add(new Line(name(row), current, row == null));
                continue;
            }
            List<Object> past = holds(v, then, row) ? values.apply(row, then.numbers()) : null;
            List<Object> three = new ArrayList<>();
            for (int i = 0; i < current.size(); i++) {
                Object a = current.get(i);
                Object b = past == null ? NO_RECORD : past.get(i);
                three.add(a);
                three.add(b);
                three.add(delta(a, b));
            }
            lines.add(new Line(name(row), three, row == null));
        }
        List<String> all = new ArrayList<>(notes);
        if (then != null && then.missing() != null) all.add("비교 기준: " + then.missing());
        return new Table(name, "업무", groups, lines, all, then == null ? null : then.label());
    }

    /** Whether the point's record holds the row: an 업무 it kept, or 합계 of rows it all kept. */
    private static boolean holds(StatusView v, Then then, Place row) {
        if (then.numbers() == null) return false;
        if (then.biz() == null) return true;
        if (row != null) return row.id() != null && then.biz().contains(row.id());
        return v.biz().stream().allMatch(b -> b.id() != null && then.biz().contains(b.id()));
    }

    private static Delta delta(Object now, Object then) {
        if (now instanceof Integer a && then instanceof Integer b) return new Delta(a - b);
        if (now instanceof Double a && then instanceof Double b) return new Delta(a - b);
        return null;
    }

    /** Now, and the point's numbers when it kept any: what decides a table's columns. */
    private static List<StatusNumbers> points(StatusView v, StatusNumbers now) {
        return v.then() == null || v.then().numbers() == null ? List.of(now) : List.of(now, v.then().numbers());
    }

    private static List<Place> rows(StatusView v) {
        List<Place> out = new ArrayList<>(v.biz());
        out.add(null); // 합계
        return out;
    }

    private static Predicate<Long> in(Place row) {
        return b -> row == null || Objects.equals(b, row.id());
    }

    private static String name(Place row) {
        return row == null ? "합계" : row.name();
    }

    private static Table requirements(StatusView v, StatusNumbers now, ItemType type, boolean rate) {
        Set<String> statuses = new LinkedHashSet<>(type.defaultStatuses());
        Set<String> extra = new TreeSet<>();
        for (StatusNumbers n : points(v, now)) {
            n.statuses().stream().filter(s -> s.type() == type && !statuses.contains(s.status())).forEach(s -> extra.add(s.status()));
        }
        statuses.addAll(extra);
        List<String> cols = new ArrayList<>(statuses);
        cols.add("합계");
        if (rate) cols.add("확인율");
        List<String> notes = new ArrayList<>();
        notes.add("상태마다 지금 그 상태인 " + type.label() + " 수입니다.");
        if (rate) notes.add(StatusRules.CONFIRM);
        return table(v, now, type.label(), List.of(new Group(null, cols)), (row, n) -> {
            Predicate<Long> here = in(row);
            List<Object> values = new ArrayList<>();
            int total = 0;
            for (String s : statuses) {
                int c = n.statuses().stream().filter(x -> x.type() == type && x.status().equals(s) && here.test(x.bizId())).mapToInt(x -> x.count()).sum();
                values.add(c);
                total += c;
            }
            values.add(total);
            if (rate) values.add(confirmRate(n, type, here));
            return values;
        }, notes);
    }

    private static Double confirmRate(StatusNumbers n, ItemType type, Predicate<Long> here) {
        int done = 0;
        int past = 0;
        for (var c : n.statuses()) {
            if (c.type() != type || !here.test(c.bizId())) continue;
            switch (c.status()) {
                case "확인완료" -> {
                    done += c.count();
                    past += c.count();
                }
                case "확인요청", "보완요청" -> past += c.count();
                default -> {}
            }
        }
        return past == 0 ? null : (double) done / past;
    }

    private static final List<String> DOC_COLUMNS = List.of("전체", "미완료", "완료율", "신규", "변경", "현행");

    private static Table documents(StatusView v, StatusNumbers now) {
        List<ItemType> types = new ArrayList<>();
        for (ItemType t : ItemType.values()) {
            if (points(v, now).stream().anyMatch(n -> n.documents().stream().anyMatch(d -> d.type() == t && d.items() > 0))) types.add(t);
        }
        List<Group> groups = types.stream().map(t -> new Group(t.label(), DOC_COLUMNS)).toList();
        BiFunction<Place, StatusNumbers, List<Object>> values = (row, n) -> {
            Predicate<Long> here = in(row);
            List<Object> out = new ArrayList<>();
            for (ItemType t : types) {
                int items = 0, undocumented = 0, added = 0, changed = 0, kept = 0;
                for (DocCount d : n.documents()) {
                    if (d.type() != t || !here.test(d.bizId())) continue;
                    items += d.items();
                    undocumented += d.undocumented();
                    added += d.added();
                    changed += d.changed();
                    kept += d.kept();
                }
                out.addAll(List.of(items, undocumented));
                out.add(items == 0 ? null : (double) (items - undocumented) / items);
                out.addAll(List.of(added, changed, kept));
            }
            return out;
        };
        List<String> notes = new ArrayList<>();
        notes.add(StatusRules.DONE);
        Map<Long, String> names = new HashMap<>();
        for (Place b : v.biz()) names.put(b.id(), b.name());
        for (ItemType t : types) {
            RequiredRule rule = v.rules().stream().filter(r -> r.type() == t).findFirst().orElse(null);
            notes.add(t.label() + ": " + StatusRules.required(rule));
            if (rule == null) continue;
            for (BizFields b : rule.biz()) {
                if (names.containsKey(b.bizId())) notes.add(t.label() + " 필수 칸 다름. " + StatusRules.biz(names.get(b.bizId()), b));
            }
        }
        notes.add(StatusRules.ORIGIN);
        return table(v, now, "문서화", groups, values, notes);
    }

    private static Table gaps(StatusView v, StatusNumbers now) {
        record Cols(Gap gap, List<ItemType> types) {}
        List<Cols> per = new ArrayList<>();
        for (Gap g : v.gapLabels().keySet()) {
            List<ItemType> types = new ArrayList<>();
            for (ItemType t : ItemType.values()) {
                if (points(v, now).stream().anyMatch(n -> n.gaps().stream().anyMatch(c -> c.gap() == g && c.type() == t && c.count() > 0))) types.add(t);
            }
            per.add(new Cols(g, types));
        }
        List<Group> groups = per.stream().map(c -> {
            List<String> cols = new ArrayList<>(c.types().stream().map(ItemType::label).toList());
            cols.add("합계");
            if (c.gap().setsAside()) cols.add("해당 없음");
            return new Group(v.gapLabels().get(c.gap()), cols);
        }).toList();
        BiFunction<Place, StatusNumbers, List<Object>> values = (row, n) -> {
            Predicate<Long> here = in(row);
            List<Object> out = new ArrayList<>();
            for (Cols c : per) {
                int total = 0;
                for (ItemType t : c.types()) {
                    int k = n.gaps().stream().filter(x -> x.gap() == c.gap() && x.type() == t && here.test(x.bizId())).mapToInt(x -> x.count()).sum();
                    out.add(k);
                    total += k;
                }
                out.add(total);
                if (c.gap().setsAside()) {
                    out.add(n.notApplicable() == null ? NO_RECORD
                            : n.notApplicable().stream().filter(x -> x.gap() == c.gap() && here.test(x.bizId())).mapToInt(x -> x.count()).sum());
                }
            }
            return out;
        };
        List<String> notes = new ArrayList<>();
        for (Gap g : v.gapLabels().keySet()) notes.add(v.gapLabels().get(g) + ": " + v.gapRules().get(g));
        notes.add(StatusRules.NOT_APPLICABLE);
        notes.add("요구사항추적표의 누락 점검도 위와 같은 기준으로 셉니다.");
        return table(v, now, "누락 점검", groups, values, notes);
    }

    private static Table trend(StatusView v) {
        List<Line> lines = v.trend().stream()
                .map(w -> new Line(w.monday().toString(), List.<Object>of(w.created(), w.submitted(), w.confirmed()), false)).toList();
        return new Table("주별 추이", "주 (월요일)", List.of(new Group(null, List.of("생성", "제출", "확인완료"))), lines,
                List.of("생성: 새로 만든 현업·BA 요구사항. 제출: 제출된 현업 요구사항. 확인완료: 확인완료된 BA 요구사항. 한 항목은 한 주에 한 번 셉니다."), null);
    }
}
