package req.excel;

import java.io.IOException;
import java.io.OutputStream;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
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
import req.common.Josa;
import req.status.Kind;
import req.status.SeoulWeek;
import req.status.StatusService;
import req.status.StatusView;
import req.status.StatusView.Place;
import req.status.WeeklyReport;
import req.status.WeeklyReport.Change;
import req.status.WeeklyReport.KindCount;
import req.status.WeeklyReport.Waiting;

/**
 * The 주간 보고 as one xlsx: 요약 (each 업무's counts by kind, then 합계 and what the record cannot answer, then the 현황's
 * tables as they are at the export), one sheet per 업무 with its changes, then 확인요청 대기 and 영향확인 대기. Every change
 * the week counted is written, not only the page's first ones, except 연결 추가: a week of linking is thousands of rows
 * no one reads, so 요약 counts them per 업무 instead, and the 업무's sheet (one whose week was only linking too) says how
 * many.
 */
@Service
public class WeeklyExporter {

    private static final Logger log = LoggerFactory.getLogger(WeeklyExporter.class);

    private static final DateTimeFormatter AT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(SeoulWeek.SEOUL);
    /** The workbook holds every open 확인요청 and 영향확인, not the page's first ten. */
    private static final int WAITING = Integer.MAX_VALUE;
    private static final int MAX_WIDTH = 50;
    private static final int FLUSH_EVERY = 1000;
    private static final int TREND_WEEKS = 8;

    /** What a request resolves to before any byte is written. */
    record Plan(String fileName, WeeklyReport report, StatusView now) {}

    private record Col<T>(String label, Function<T, Object> value) {}

    private final StatusService status;
    private final ExportRepository exports;

    WeeklyExporter(StatusService status, ExportRepository exports) {
        this.status = status;
        this.exports = exports;
    }

    /** Reads the report; throws the 400/404 a stream could no longer report. */
    Plan plan(long projectId, LocalDate week, List<Long> bizIds) {
        String project = exports.projectName(projectId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "프로젝트를 찾을 수 없습니다."));
        SeoulWeek w = status.week(week);
        StatusService.Scope scope = status.scope(projectId, bizIds, null);
        WeeklyReport r = status.weekly(projectId, w, scope, Integer.MAX_VALUE, WAITING);
        StatusView now = status.status(projectId, scope, TREND_WEEKS);
        return new Plan(XlsxExporter.fileSafe(project) + "_주간보고_" + w.monday().format(DateTimeFormatter.BASIC_ISO_DATE) + ".xlsx", r, now);
    }

    /** Streams the workbook; a failure after the first bytes is logged and rethrown, as in {@link XlsxExporter}. */
    void write(OutputStream out, Plan plan) throws IOException {
        WeeklyReport r = plan.report();
        String week = "주간 보고 · " + r.week() + " ~ " + r.week().plusDays(6) + " · " + AT.format(r.at()) + " 기준";
        Map<Long, String> names = new HashMap<>();
        for (Place b : r.biz()) names.put(b.id(), b.name());
        Function<Long, String> bizName = id -> names.getOrDefault(id, id == null ? "업무 없음" : "");
        try {
            Workbook wb = new Workbook(out, "req", null);
            summary(wb, week, r, bizName, plan.now());
            Set<String> taken = new HashSet<>(List.of("요약", "확인요청 대기", "영향확인 대기"));
            List<Col<Change>> changeCols = List.of(new Col<>("구분", c -> c.kind().label()), new Col<>("코드", c -> c.item().code()),
                    new Col<>("이름", c -> c.deleted() ? c.item().name() + " (삭제됨)" : c.item().name()), new Col<>("유형", c -> c.item().type().label()),
                    new Col<>("시각", c -> AT.format(c.at())), new Col<>("누가", c -> c.by() == null ? "" : c.by().name()),
                    new Col<>("내용", c -> c.detail() == null ? "" : c.detail()));
            Map<Long, Integer> linked = new HashMap<>();
            for (KindCount c : r.counts()) if (c.kind() == Kind.LINKED && c.bizId() != null) linked.put(c.bizId(), c.count());
            for (Place b : r.biz()) {
                List<Change> mine = r.changes().stream().filter(c -> c.kind() != Kind.LINKED && Objects.equals(c.bizId(), b.id()))
                        .sorted(Comparator.comparing((Change c) -> c.kind()).thenComparing(Change::at, Comparator.reverseOrder())).toList();
                int links = b.id() == null ? 0 : linked.getOrDefault(b.id(), 0);
                if (mine.isEmpty() && links == 0) continue;
                String note = links == 0 ? null : Kind.LINKED.label() + " " + links + "건은 하나씩 적지 않습니다. 수는 요약에 있습니다.";
                sheet(wb, unique(taken, b.name()), b.name() + " · " + week, changeCols, mine, note);
            }
            sheet(wb, "확인요청 대기", "확인요청 대기 · 오래 기다린 순 · " + AT.format(r.at()) + " 기준", waitingCols(r.at(), bizName, "요청 시각", "요청한 사람"),
                    r.confirmWaiting(), null);
            sheet(wb, "영향확인 대기", "영향확인 대기 · 오래 기다린 순 · " + AT.format(r.at()) + " 기준", waitingCols(r.at(), bizName, "시작", null),
                    r.impactWaiting(), null);
            wb.finish();
            out.flush();
        } catch (IOException e) {
            if (DisconnectedClientHelper.isClientDisconnectedException(e)) log.info("weekly report export cancelled by the client");
            else log.warn("weekly report export aborted: {}", e.toString());
            throw e;
        } catch (RuntimeException | Error e) {
            log.error("weekly report export failed", e);
            throw e;
        }
    }

    private static void summary(Workbook wb, String week, WeeklyReport r, Function<Long, String> bizName, StatusView now) throws IOException {
        Worksheet ws = wb.newWorksheet("요약");
        Kind[] kinds = Kind.values();
        ws.inlineString(0, 0, XlsxExporter.clean(week));
        ws.style(0, 0).bold().set();
        ws.inlineString(1, 0, "업무");
        for (int k = 0; k < kinds.length; k++) ws.inlineString(1, k + 1, kinds[k].label());
        ws.range(1, 0, 1, kinds.length).style().bold().fillColor("EEF2F6").set();
        Map<String, Integer> counts = new HashMap<>();
        for (KindCount c : r.counts()) counts.put(c.kind() + ":" + c.bizId(), c.count());
        int row = 2;
        for (Place b : r.biz()) {
            ws.inlineString(row, 0, XlsxExporter.clean(bizName.apply(b.id())));
            for (int k = 0; k < kinds.length; k++) ws.value(row, k + 1, counts.getOrDefault(kinds[k] + ":" + b.id(), 0));
            row++;
        }
        ws.inlineString(row, 0, "합계");
        for (int k = 0; k < kinds.length; k++) ws.value(row, k + 1, r.totals().getOrDefault(kinds[k], 0));
        ws.range(row, 0, row, kinds.length).style().bold().set();
        row += 2;
        List<String> notes = new ArrayList<>();
        for (WeeklyReport.Unrecorded u : r.unrecorded()) {
            notes.add(Josa.topic(u.kind().label()) + " " + AT.format(u.since()) + "부터 셉니다.");
        }
        notes.add("연결은 양쪽 끝의 업무에 각각 셉니다. 합계에는 한 번만 셉니다.");
        notes.add("항목은 지금 속한 업무로 셉니다.");
        notes.add("업무 시트에는 연결 추가를 하나씩 적지 않습니다. 수는 이 표에 있습니다.");
        for (String n : notes) ws.inlineString(row++, 0, n);
        row++;
        ws.inlineString(row, 0, XlsxExporter.clean("현황 · " + AT.format(now.at()) + " 기준 (내려받은 시각의 숫자입니다)"));
        ws.style(row, 0).bold().set();
        row++;
        int widest = kinds.length + 1;
        for (StatusExporter.Table t : StatusExporter.tables(now)) {
            row++;
            ws.inlineString(row, 0, t.name());
            ws.style(row, 0).bold().set();
            row = StatusExporter.write(ws, row + 1, t);
            widest = Math.max(widest, t.width());
        }
        ws.width(0, 18);
        for (int k = 0; k < kinds.length; k++) ws.width(k + 1, Math.max(10, width(kinds[k].label()) + 2));
        for (int c = kinds.length + 1; c < widest; c++) ws.width(c, 11);
        ws.freezePane(1, 2);
        ws.finish();
    }

    private static List<Col<Waiting>> waitingCols(Instant at, Function<Long, String> bizName, String since, String by) {
        List<Col<Waiting>> cols = new ArrayList<>(List.of(new Col<>("코드", w -> w.item().code()), new Col<>("이름", w -> w.item().name()),
                new Col<>("유형", w -> w.item().type().label()), new Col<>("업무", w -> bizName.apply(w.bizId())),
                new Col<>(since, w -> AT.format(w.since())), new Col<>("대기 일수", w -> Duration.between(w.since(), at).toDays())));
        if (by != null) cols.add(new Col<>(by, w -> w.by() == null ? "" : w.by().name()));
        cols.add(new Col<>("내용", w -> w.note() == null ? "" : w.note()));
        return cols;
    }

    /** {@code note}: a line under the rows, after a blank one; null for none. */
    private static <T> void sheet(Workbook wb, String name, String line, List<Col<T>> cols, List<T> rows, String note) throws IOException {
        Worksheet ws = wb.newWorksheet(name);
        double[] widths = new double[cols.size()];
        for (int c = 0; c < cols.size(); c++) widths[c] = width(cols.get(c).label());
        for (T t : rows) {
            for (int c = 0; c < cols.size(); c++) {
                Object v = cols.get(c).value().apply(t);
                if (v != null) widths[c] = Math.max(widths[c], width(v.toString()));
            }
        }
        for (int c = 0; c < cols.size(); c++) ws.width(c, Math.min(widths[c] + 2, MAX_WIDTH));
        ws.inlineString(0, 0, XlsxExporter.clean(line));
        ws.style(0, 0).bold().set();
        for (int c = 0; c < cols.size(); c++) ws.inlineString(1, c, cols.get(c).label());
        ws.range(1, 0, 1, cols.size() - 1).style().bold().fillColor("EEF2F6").set();
        ws.freezePane(0, 2);
        ws.flush();
        int row = 2;
        for (T t : rows) {
            for (int c = 0; c < cols.size(); c++) {
                Object v = cols.get(c).value().apply(t);
                if (v instanceof Number n) ws.value(row, c, n);
                else if (v != null && !v.toString().isEmpty()) ws.inlineString(row, c, XlsxExporter.clean(v.toString()));
            }
            if (++row % FLUSH_EVERY == 0) ws.flush();
        }
        if (note != null) ws.inlineString(row + 1, 0, note);
        ws.finish();
    }

    /** The 업무's sheet name, made unique against the others and the fixed ones. */
    private static String unique(Set<String> taken, String name) {
        String base = XlsxExporter.sheetName(name);
        String out = base;
        for (int n = 2; !taken.add(out); n++) out = XlsxExporter.sheetName(base.substring(0, Math.min(base.length(), 26)) + " (" + n + ")");
        return out;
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
