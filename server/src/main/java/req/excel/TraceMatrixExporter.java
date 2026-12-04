package req.excel;

import java.io.IOException;
import java.io.OutputStream;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import org.dhatim.fastexcel.Workbook;
import org.dhatim.fastexcel.Worksheet;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.util.DisconnectedClientHelper;
import req.common.ApiException;
import req.matrix.Gap;
import req.matrix.TraceMatrixService;
import req.matrix.TraceMatrixView;
import req.matrix.TraceMatrixView.Item;
import req.matrix.TraceMatrixView.NotApplicable;
import req.matrix.TraceMatrixView.Row;
import req.project.BizView;
import req.project.ProjectRepository;
import req.project.SystemView;

/**
 * The 요구사항추적표 as an xlsx, exactly as the page shows it. The page filters on the client, so it sends the keys of the
 * rows it shows in its order, the ids of each gap list, and its filters. Rows and lists come from a fresh build, and a key
 * or id that build no longer has is skipped. Sheet 추적표, then one sheet per gap kind in the page's order, each list's
 * 해당 없음 items (with why, who and when) right after it (요구사항 없는 신규 항목, 산출물 없는 IT 요건); the first line
 * of each says when the build was made and which filters the page had.
 */
@Service
public class TraceMatrixExporter {

    private static final Logger log = LoggerFactory.getLogger(TraceMatrixExporter.class);

    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final DateTimeFormatter AT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(KST);
    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyyMMdd").withZone(KST);
    private static final Set<String> ORIGINS = Set.of("신규", "변경", "현행");
    private static final String ALL = "전체";
    private static final String TITLE = "요구사항추적표";
    private static final String NOT_APPLICABLE = "해당 없음";
    /** RFP 요구사항 and the 현업 요구사항 and BA 요구사항 · IT 요건 columns stay in view while scrolling right, as on the page. */
    private static final int REQUIREMENT_COLUMNS = 7;
    private static final int MAX_WIDTH = 40;
    private static final int FLUSH_EVERY = 1000;

    /** A row by its 현업 요구사항 and its BA 요구사항 or IT 요건 ({@link Row#req()}). */
    public record RowKey(Long biz, Long req) {}

    /** The heading over a row's BA 요구사항 or IT 요건, as on the page. */
    public static final String REQ = "BA 요구사항 · IT 요건";

    /** The page's filters: one of the project's 업무 and 현행 시스템 by id, a 구분 label. Null is 전체. */
    public record Filter(Long bizId, Long systemId, String origin) {}

    /** {@code notApplicable}: the ids of the 해당 없음 list the page shows, in its order. */
    public record Request(List<RowKey> rows, Map<Gap, List<Long>> gaps, Filter filter, List<Long> notApplicable) {
        public Request {
            rows = rows == null ? List.of() : rows;
            gaps = gaps == null ? Map.of() : gaps;
            filter = filter == null ? new Filter(null, null, null) : filter;
            notApplicable = notApplicable == null ? List.of() : notApplicable;
        }
    }

    /**
     * What a request resolves to before any byte is written: the build, the rows, gap items and 해당 없음 items to write,
     * the first lines.
     */
    record Plan(String fileName, TraceMatrixView view, List<Row> rows, Map<Gap, List<Item>> gaps, List<SetAside> notApplicable, String matrixLine,
            String gapLine, Map<Long, String> bizNames) {}

    /** A 해당 없음 row of the sheet: the item and why, who, when. */
    record SetAside(Item item, NotApplicable why) {}

    /** One column: its header (a group over a label, or the group alone) and the lines an element shows in it. */
    private record Col<T>(String group, String label, Function<T, List<String>> lines) {}

    private final TraceMatrixService matrices;
    private final ExportRepository exports;
    private final ProjectRepository projects;

    TraceMatrixExporter(TraceMatrixService matrices, ExportRepository exports, ProjectRepository projects) {
        this.matrices = matrices;
        this.exports = exports;
        this.projects = projects;
    }

    /** Checks the request and builds the matrix; throws the 400/404 a stream could no longer report. */
    Plan plan(long projectId, Request r) {
        String project = exports.projectName(projectId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "프로젝트를 찾을 수 없습니다."));
        Filter f = r.filter();
        String biz = f.bizId() == null ? ALL : projects.bizById(projectId, f.bizId()).map(BizView::name)
                .orElseThrow(() -> invalidFilter("업무를 찾을 수 없습니다."));
        String system = f.systemId() == null ? ALL : projects.systemById(projectId, f.systemId()).map(SystemView::name)
                .orElseThrow(() -> invalidFilter("현행 시스템을 찾을 수 없습니다."));
        if (f.origin() != null && !ORIGINS.contains(f.origin())) throw invalidFilter("구분은 신규, 변경, 현행 중 하나입니다.");

        TraceMatrixView v = matrices.view(projectId);
        Map<RowKey, Row> byKey = new HashMap<>();
        for (Row row : v.rows()) byKey.put(new RowKey(row.biz(), row.req()), row);
        List<Row> rows = new LinkedHashSet<>(r.rows()).stream().filter(byKey::containsKey).map(byKey::get).toList();
        Map<Gap, List<Item>> gaps = new EnumMap<>(Gap.class);
        for (var list : v.gaps()) {
            Set<Long> in = new HashSet<>(list.ids());
            gaps.put(list.gap(), new LinkedHashSet<>(r.gaps().getOrDefault(list.gap(), List.of())).stream().filter(in::contains)
                    .map(v.items()::get).toList());
        }

        Map<Long, NotApplicable> setAside = new HashMap<>();
        for (NotApplicable n : v.notApplicable()) setAside.put(n.id(), n);
        List<SetAside> notApplicable = new LinkedHashSet<>(r.notApplicable()).stream().filter(setAside::containsKey)
                .map(id -> new SetAside(v.items().get(id), setAside.get(id))).toList();

        Map<Long, String> bizNames = new HashMap<>();
        for (BizView b : projects.biz(projectId)) bizNames.put(b.id(), b.name());
        // The page offers 현행 시스템 only with two or more, or once one is chosen (web/src/lookups.ts systemsShown).
        boolean systemShown = f.systemId() != null || projects.systems(projectId).size() >= 2;
        String place = AT.format(v.at()) + " 기준 · 업무: " + biz + (systemShown ? " · 현행 시스템: " + system : "");
        String matrixLine = TITLE + " · " + place + " · 구분: " + (f.origin() == null ? ALL : f.origin());
        String file = XlsxExporter.fileSafe(project) + "_" + TITLE + "_" + STAMP.format(v.at()) + ".xlsx";
        return new Plan(file, v, rows, gaps, notApplicable, matrixLine, place, bizNames);
    }

    private static ApiException invalidFilter(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_FILTER", message);
    }

    /**
     * Streams the workbook. As in {@link XlsxExporter}, a failure after the first bytes is logged and rethrown, so the
     * download fails rather than passing a truncated file off as finished.
     */
    void write(OutputStream out, Plan plan) throws IOException {
        try {
            Workbook wb = new Workbook(out, "req", null);
            sheet(wb, TITLE, plan.matrixLine(), matrixColumns(plan.view()), plan.rows());
            List<Col<Item>> gapCols = gapColumns(plan.view().items(), plan.bizNames());
            for (var list : plan.view().gaps()) {
                sheet(wb, list.label(), list.label() + " · " + plan.gapLine(), gapCols, plan.gaps().get(list.gap()));
                if (list.gap().setsAside()) {
                    List<SetAside> off = plan.notApplicable().stream().filter(a -> a.why().gap() == list.gap()).toList();
                    String name = list.gap() == Gap.NEW_WITHOUT_REQ ? NOT_APPLICABLE : NOT_APPLICABLE + " (IT 요건)";
                    sheet(wb, name, NOT_APPLICABLE + " · " + list.label() + "에서 뺀 항목 · " + plan.gapLine(), setAsideColumns(gapCols), off);
                }
            }
            wb.finish();
            out.flush();
        } catch (IOException e) {
            if (DisconnectedClientHelper.isClientDisconnectedException(e)) log.info("trace-matrix export cancelled by the client");
            else log.warn("trace-matrix export aborted: {}", e.toString());
            throw e;
        } catch (RuntimeException | Error e) {
            log.error("trace-matrix export failed", e);
            throw e;
        }
    }

    /** As the page draws it: codes, a child as "parent › code", names, statuses, and each 산출물 with its 구분. */
    private static List<Col<Row>> matrixColumns(TraceMatrixView v) {
        Map<Long, Item> items = v.items();
        Function<Item, String> code = it -> code(items, it);
        Function<List<Long>, List<String>> entries = ids -> ids.stream().map(items::get)
                .map(it -> it.origin().isEmpty() ? code.apply(it) : code.apply(it) + " (" + it.origin() + ")").toList();
        Function<Row, Item> biz = r -> r.biz() == null ? null : items.get(r.biz());
        Function<Row, Item> req = r -> r.req() == null ? null : items.get(r.req());

        List<Col<Row>> cols = new ArrayList<>();
        cols.add(new Col<>("RFP 요구사항", null, r -> lines(r.goal() == null ? null : items.get(r.goal()), code)));
        cols.add(new Col<>("현업 요구사항", "코드", r -> lines(biz.apply(r), code)));
        cols.add(new Col<>("현업 요구사항", "이름", r -> lines(biz.apply(r), Item::name)));
        cols.add(new Col<>("현업 요구사항", "상태", r -> lines(biz.apply(r), Item::status)));
        cols.add(new Col<>(REQ, "코드", r -> lines(req.apply(r), code)));
        cols.add(new Col<>(REQ, "이름", r -> lines(req.apply(r), Item::name)));
        cols.add(new Col<>(REQ, "상태", r -> lines(req.apply(r), Item::status)));
        for (var c : v.columns()) cols.add(new Col<>(c.label(), null, r -> entries.apply(r.cells().getOrDefault(c.type(), List.of()))));
        cols.add(new Col<>("단위테스트", null, r -> entries.apply(r.tests())));
        return cols;
    }

    private static List<Col<Item>> gapColumns(Map<Long, Item> items, Map<Long, String> bizNames) {
        return List.of(
                new Col<>("유형", null, it -> lines(it, i -> i.type().label())),
                new Col<>("코드", null, it -> lines(it, i -> code(items, i))),
                new Col<>("이름", null, it -> lines(it, Item::name)),
                new Col<>("구분", null, it -> lines(it, Item::origin)),
                new Col<>("업무", null, it -> lines(it, i -> i.bizId() == null ? null : bizNames.get(i.bizId()))),
                new Col<>("상태", null, it -> lines(it, Item::status)));
    }

    /** The gap columns, then the 해당 없음's reason, who set it and when. */
    private static List<Col<SetAside>> setAsideColumns(List<Col<Item>> gapCols) {
        List<Col<SetAside>> cols = new ArrayList<>();
        for (Col<Item> c : gapCols) cols.add(new Col<>(c.group(), c.label(), a -> c.lines().apply(a.item())));
        cols.add(new Col<>("해당 없음 사유", null, a -> List.of(a.why().reason())));
        cols.add(new Col<>("처리한 사람", null, a -> List.of(a.why().by())));
        cols.add(new Col<>("처리 일시", null, a -> List.of(AT.format(a.why().at()))));
        return cols;
    }

    private static String code(Map<Long, Item> items, Item it) {
        Item parent = it.parentId() == null ? null : items.get(it.parentId());
        return parent == null ? it.code() : parent.code() + " › " + it.code();
    }

    private static List<String> lines(Item it, Function<Item, String> field) {
        String s = it == null ? null : field.apply(it);
        return s == null || s.isEmpty() ? List.of() : List.of(s);
    }

    /**
     * Row 1 is {@code line}. Then the header, in two rows when a column has a label under its group (a column without one
     * spans both). Then a row per element, as high as its longest list of lines.
     */
    private static <T> void sheet(Workbook wb, String name, String line, List<Col<T>> cols, List<T> rows) throws IOException {
        Worksheet ws = wb.newWorksheet(XlsxExporter.sheetName(name));
        boolean grouped = cols.stream().anyMatch(c -> c.label() != null);
        int head = grouped ? 3 : 2;
        double[] widths = new double[cols.size()];
        for (int c = 0; c < cols.size(); c++) widths[c] = width(cols.get(c).label() == null ? cols.get(c).group() : cols.get(c).label());
        for (T r : rows) {
            for (int c = 0; c < cols.size(); c++) for (String s : cols.get(c).lines().apply(r)) widths[c] = Math.max(widths[c], width(s));
        }
        for (int c = 0; c < cols.size(); c++) ws.width(c, Math.min(widths[c] + 2, MAX_WIDTH));

        ws.inlineString(0, 0, XlsxExporter.clean(line));
        ws.style(0, 0).bold().set();
        for (int c = 0; c < cols.size(); c++) {
            Col<T> col = cols.get(c);
            if (col.label() == null) {
                ws.inlineString(1, c, col.group());
                if (grouped) ws.range(1, c, 2, c).merge();
                continue;
            }
            ws.inlineString(2, c, col.label());
            if (c > 0 && col.group().equals(cols.get(c - 1).group())) continue;
            int last = c;
            while (last + 1 < cols.size() && col.group().equals(cols.get(last + 1).group())) last++;
            ws.inlineString(1, c, col.group());
            if (last > c) ws.range(1, c, 1, last).merge();
        }
        ws.range(1, 0, head - 1, cols.size() - 1).style().bold().fillColor("EEF2F6").verticalAlignment("center").set();
        ws.freezePane(grouped ? REQUIREMENT_COLUMNS : 0, head);
        ws.flush();

        int row = head;
        for (T r : rows) {
            List<List<String>> cells = new ArrayList<>(cols.size());
            int height = 1;
            for (var col : cols) {
                List<String> lines = col.lines().apply(r);
                cells.add(lines);
                height = Math.max(height, lines.size());
            }
            for (int c = 0; c < cells.size(); c++) {
                if (!cells.get(c).isEmpty()) ws.inlineString(row, c, XlsxExporter.clean(String.join("\n", cells.get(c))));
                if (height > 1) ws.style(row, c).wrapText(true).verticalAlignment("top").set();
            }
            if (height > 1) ws.rowHeight(row, 15.0 * height);
            if (++row % FLUSH_EVERY == 0) ws.flush();
        }
        ws.finish();
    }

    /** Excel's column width of a line, in characters: Hangul and the other wide scripts count two. */
    private static double width(String s) {
        double w = 0;
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            w += ch >= 0x2E80 || ch >= 0x1100 && ch <= 0x11FF ? 2 : 1;
        }
        return w;
    }
}
