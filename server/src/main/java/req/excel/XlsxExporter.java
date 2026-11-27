package req.excel;

import java.io.IOException;
import java.io.OutputStream;
import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.dhatim.fastexcel.Workbook;
import org.dhatim.fastexcel.Worksheet;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.util.DisconnectedClientHelper;
import req.auth.UserPrincipal;
import req.baseline.BaselineChanges;
import req.baseline.BaselineLabels;
import req.baseline.BaselineLabels.FrozenTemplate;
import req.baseline.BaselineService;
import req.baseline.BaselineView;
import req.common.ApiException;
import req.meta.FieldType;
import req.meta.LinkType;
import req.template.FieldDef;
import req.template.TemplateRepository;

/**
 * Writes one list as an xlsx, streaming: the ids are read in chunks of {@value #CHUNK}, each chunk's values come from a
 * handful of queries, and the rows are flushed to the output before the next chunk, so 50,000 rows never sit in memory.
 * Text goes in as inline string cells (never formulas), so {@code =1+1} reads back as that text.
 */
@Service
public class XlsxExporter {

    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(XlsxExporter.class);

    static final int CHUNK = 1000;
    static final int MAX_ITEMS = 50_000;
    private static final int MAX_CELL_CHARS = 32_767;
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyyMMdd");
    private static final DateTimeFormatter TITLE_AT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(KST);
    /** How much of the conditions a file name takes, in characters. */
    private static final int MAX_NAME_CONDITIONS = 60;
    private static final String ILLEGAL_FILE_CHARS = "[\\\\/:*?\"<>|\\p{Cntrl}]";

    /**
     * What a request resolves to before any byte is written: the project name, the columns, the sheet, and where the rows
     * are read (the live tables, or a baseline's copy, and with a compare the other point too).
     */
    /** {@code title}: the first row, above the header, when the list was narrowed; null otherwise. */
    record Plan(String projectName, String sheetName, List<ExportColumns.Column> columns, List<Long> ids, String fileName, ExportRows rows,
            String title) {}

    private final ExportRepository repo;
    private final TemplateRepository templates;
    private final BaselineService baselines;
    private final BaselineChanges compare;
    private final Clock clock;

    XlsxExporter(ExportRepository repo, TemplateRepository templates, BaselineService baselines, BaselineChanges compare, Clock clock) {
        this.repo = repo;
        this.templates = templates;
        this.baselines = baselines;
        this.compare = compare;
        this.clock = clock;
    }

    /** Validates the request and names the file; throws the 400/404 a stream could no longer report. */
    Plan plan(ExportSpec spec) {
        if (spec.type() == null) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TYPE", "목록 종류가 없습니다.");
        String project = repo.projectName(spec.projectId())
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "프로젝트를 찾을 수 없습니다."));
        if (spec.itemIds().size() > MAX_ITEMS) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "BATCH_TOO_LARGE", "한 번에 " + MAX_ITEMS + "건까지 내보낼 수 있습니다.");
        }
        if (spec.baselineId() != null) return frozenPlan(spec, project);
        List<FieldDef> fields = new ArrayList<>();
        boolean statuses = false;
        var t = templates.template(spec.projectId(), spec.type(), false);
        if (t.isPresent()) {
            statuses = !t.get().statuses().isEmpty();
            for (var f : templates.liveFields(t.get().id())) {
                fields.add(new FieldDef(f.key(), f.label(), f.type(), f.options(), f.required(), f.bizId()));
            }
        }
        var available = ExportColumns.available(spec.type(), fields, statuses);
        ExportRows rows = compared(spec, available, repo);
        var columns = ExportColumns.resolve(available, spec.columns());
        String label = spec.type().label();
        String file = fileSafe(project) + "_" + fileSafe(label) + narrowed(spec) + "_" + LocalDate.now(clock.withZone(KST)).format(STAMP) + ".xlsx";
        return new Plan(project, sheetName(label), columns, distinctPositive(spec.itemIds()), file, rows, title(spec, label));
    }

    /**
     * With a compare: the 비교 and 바뀐 곳 columns, and rows read first where the list is and then, for a row only the
     * other point has, there. 400 SAME_POINT when both are one point, 404 for another project's baseline.
     */
    private ExportRows compared(ExportSpec spec, Map<String, ExportColumns.Column> available, ExportRows own) {
        if (spec.compare() == null) return own;
        Long against = spec.compare().against();
        ExportColumns.addChanges(available, spec.type(), compare.between(spec.projectId(), spec.type(), spec.baselineId(), against));
        ExportRows other = against == null ? repo : repo.frozen(against, baselines.labels(spec.projectId(), against).names());
        return new ComparedExportRows(own, other);
    }

    /**
     * The list as of a baseline: labelled by the template it was taken with, without the comment and file counts it does
     * not hold, and named after it. 404 for a baseline of another project.
     */
    private Plan frozenPlan(ExportSpec spec, String project) {
        BaselineView baseline = baselines.find(spec.projectId(), spec.baselineId());
        BaselineLabels labels = baselines.labels(spec.projectId(), spec.baselineId());
        FrozenTemplate t = labels.templates().get(spec.type());
        var available = ExportColumns.available(spec.type(), t == null ? List.of() : t.fields(), t != null && !t.statuses().isEmpty());
        available.keySet().removeIf(k -> k.startsWith("count:"));
        ExportRows rows = compared(spec, available, repo.frozen(spec.baselineId(), labels.names()));
        var columns = ExportColumns.resolve(available, spec.columns());
        String label = spec.type().label();
        String file = fileSafe(project) + "_" + fileSafe(label) + "_" + fileSafe(baseline.name()) + narrowed(spec) + "_"
                + LocalDate.now(clock.withZone(KST)).format(STAMP) + ".xlsx";
        return new Plan(project, sheetName(label), columns, distinctPositive(spec.itemIds()), file, rows, title(spec, label + " · 기준선 " + baseline.name()));
    }

    /** The conditions in the file name: "_업무 현황 가 상태 제출", cut to stay a file name; "" for the whole list. */
    private static String narrowed(ExportSpec spec) {
        if (spec.conditions().isEmpty()) return "";
        String s = fileSafe(String.join(" ", spec.conditions())).replaceAll("\\s+", " ");
        return "_" + (s.length() > MAX_NAME_CONDITIONS ? s.substring(0, MAX_NAME_CONDITIONS).strip() : s);
    }

    /** The first row of a narrowed list: what it shows, under which conditions, as of when; null for the whole list. */
    private String title(ExportSpec spec, String what) {
        if (spec.conditions().isEmpty()) return null;
        return clean(what + " · " + String.join(" · ", spec.conditions()) + " · " + TITLE_AT.format(clock.instant()) + " 기준");
    }

    public void write(OutputStream out, ExportSpec spec, UserPrincipal u) throws IOException {
        write(out, spec, plan(spec));
    }

    /**
     * Streams the workbook. A failure after the first bytes cannot become an error response, and a truncated zip must
     * never pass for a finished file: it is logged and rethrown, so the connection is aborted and the client sees the
     * download fail. A client that went away (a cancelled download) is one INFO line; nothing failed.
     */
    void write(OutputStream out, ExportSpec spec, Plan plan) throws IOException {
        int[] written = {0};
        try {
            stream(out, spec, plan, written);
        } catch (IOException e) {
            if (DisconnectedClientHelper.isClientDisconnectedException(e)) {
                // a cancelled download (the tab closed, 취소): nothing failed here, so one quiet line
                log.info("export cancelled by the client: project={} type={} rows written={} of {}", spec.projectId(), spec.type(), written[0],
                        plan.ids().size());
            } else {
                log.warn("export aborted: project={} type={} rows written={} of {}: {}", spec.projectId(), spec.type(), written[0],
                        plan.ids().size(), e.toString());
            }
            throw e;
        } catch (RuntimeException | Error e) {
            log.error("export failed: project={} type={} rows written={} of {}", spec.projectId(), spec.type(), written[0], plan.ids().size(), e);
            throw e;
        }
    }

    private void stream(OutputStream out, ExportSpec spec, Plan plan, int[] written) throws IOException {
        Workbook wb = new Workbook(out, "req", null);
        Worksheet ws = wb.newWorksheet(plan.sheetName());
        List<ExportColumns.Column> cols = plan.columns();
        // A narrowed list says so on its first row; the header follows, and 엑셀 가져오기 finds it there (ImportService).
        int head = plan.title() == null ? 0 : 1;
        if (head == 1) {
            ws.inlineString(0, 0, plan.title());
            ws.style(0, 0).bold().set();
        }
        for (int c = 0; c < cols.size(); c++) {
            ws.inlineString(head, c, cols.get(c).label());
            ws.style(head, c).bold().set();
            Integer px = spec.widths().get(cols.get(c).key());
            if (px != null && px > 0) ws.width(c, Math.min(px, 1800) / 7.0);
        }
        ws.freezePane(0, head + 1);
        ws.flush();

        boolean[] need = needs(cols);
        Set<LinkType> linkTypes = linkTypes(cols);
        int row = head + 1;
        for (int from = 0; from < plan.ids().size(); from += CHUNK) {
            List<Long> ids = plan.ids().subList(from, Math.min(from + CHUNK, plan.ids().size()));
            Chunk chunk = load(plan.rows(), spec, ids, cols, need, linkTypes);
            for (long id : ids) {
                ItemData item = chunk.items.get(id);
                if (item == null) continue; // not in this project and type, or deleted
                for (int c = 0; c < cols.size(); c++) put(ws, row, c, cols.get(c).value().of(chunk, item, row - head));
                row++;
                written[0]++;
            }
            ws.flush();
        }
        wb.finish();
        out.flush();
    }

    private static final int USERS = 0, ITEMS = 1, REQ = 2, COMMENTS = 3, FILES = 4, IMPACT = 5, ANALYSIS = 6;

    private static boolean[] needs(List<ExportColumns.Column> cols) {
        boolean[] need = new boolean[7];
        for (var c : cols) {
            need[REQ] |= c.key().equals("originLabel");
            need[COMMENTS] |= c.key().equals("count:comments");
            need[FILES] |= c.key().equals("count:attachments");
            need[IMPACT] |= c.key().equals("count:impact");
            need[ANALYSIS] |= c.key().equals("count:ai") || c.key().equals("count:proposals");
        }
        return need;
    }

    private static Set<LinkType> linkTypes(List<ExportColumns.Column> cols) {
        Set<LinkType> out = new HashSet<>();
        for (var c : cols) {
            if (c.key().startsWith("link:")) out.add(LinkType.valueOf(c.key().split(":")[1]));
        }
        return out;
    }

    private static Chunk load(ExportRows rows, ExportSpec spec, List<Long> ids, List<ExportColumns.Column> cols, boolean[] need,
            Set<LinkType> linkTypes) {
        Chunk chunk = new Chunk();
        rows.items(chunk, spec.projectId(), spec.type(), ids);
        if (chunk.items.isEmpty()) return chunk;
        Set<Long> found = new HashSet<>(chunk.items.keySet());
        if (need[REQ]) rows.reqItemLinks(chunk, found);
        if (need[COMMENTS]) rows.openThreads(chunk, found);
        if (need[FILES]) rows.files(chunk, found);
        if (need[IMPACT]) rows.impactSources(chunk, found);
        if (need[ANALYSIS]) rows.analysis(chunk, found);
        if (!linkTypes.isEmpty()) rows.links(chunk, found, linkTypes);
        // USER and ITEM_REF cells hold ids: look their names up for the whole chunk at once
        Set<Long> users = new LinkedHashSet<>();
        Set<Long> refs = new LinkedHashSet<>();
        for (var c : cols) {
            FieldType ft = c.fieldType();
            if (ft != FieldType.USER && ft != FieldType.ITEM_REF) continue;
            String key = c.key().substring("fields.".length());
            for (ItemData it : chunk.items.values()) {
                if (it.fields().get(key) instanceof Number n) (ft == FieldType.USER ? users : refs).add(n.longValue());
            }
        }
        rows.userNames(chunk, users);
        rows.itemCodes(chunk, refs);
        return chunk;
    }

    private static void put(Worksheet ws, int r, int c, Object v) {
        switch (v) {
            case null -> { }
            case LocalDate d -> {
                ws.value(r, c, d);
                ws.style(r, c).format("yyyy-mm-dd").set();
            }
            case Number n -> ws.value(r, c, n);
            default -> {
                String s = clean(v.toString());
                if (!s.isEmpty()) ws.inlineString(r, c, s);
            }
        }
    }

    /** XML-illegal control characters out, and Excel's 32,767-character cell limit. */
    static String clean(String s) {
        StringBuilder sb = null;
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            boolean bad = ch < 0x20 && ch != '\t' && ch != '\n' && ch != '\r' || ch == 0xFFFE || ch == 0xFFFF;
            if (bad && sb == null) sb = new StringBuilder(s.length()).append(s, 0, i);
            if (sb != null && !bad) sb.append(ch);
        }
        String r = sb == null ? s : sb.toString();
        return r.length() > MAX_CELL_CHARS ? r.substring(0, MAX_CELL_CHARS) : r;
    }

    static String fileSafe(String s) {
        String r = s.replaceAll(ILLEGAL_FILE_CHARS, "").strip();
        return r.isEmpty() ? "export" : r;
    }

    static String sheetName(String label) {
        String r = label.replaceAll("[\\[\\]:*?/\\\\]", "").strip();
        if (r.isEmpty()) r = "Sheet1";
        return r.length() > 31 ? r.substring(0, 31) : r;
    }

    private static List<Long> distinctPositive(List<Long> ids) {
        Set<Long> seen = new LinkedHashSet<>();
        for (Long id : ids) if (id != null && id > 0) seen.add(id);
        return List.copyOf(seen);
    }
}
