package req.excel;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import req.attachment.ContentDisposition;
import req.auth.UserPrincipal;
import req.meta.ItemType;

/** Lists, the 요구사항추적표 and the 주간 보고 as xlsx, for every signed-in role. The workbook is written straight to the response. */
@RestController
public class ExportController {

    private static final MediaType XLSX = MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");

    /** The request body: an {@link ExportSpec} without the project, which the path gives. */
    record Body(ItemType type, List<Long> itemIds, List<String> columns, Map<String, Integer> widths, Long baselineId,
            ExportSpec.Compare compare, List<String> conditions) {}

    private final XlsxExporter exporter;
    private final TraceMatrixExporter matrixExporter;
    private final WeeklyExporter weeklyExporter;
    private final StatusExporter statusExporter;

    public ExportController(XlsxExporter exporter, TraceMatrixExporter matrixExporter, WeeklyExporter weeklyExporter, StatusExporter statusExporter) {
        this.exporter = exporter;
        this.matrixExporter = matrixExporter;
        this.weeklyExporter = weeklyExporter;
        this.statusExporter = statusExporter;
    }

    @PostMapping("/api/projects/{p}/export")
    ResponseEntity<StreamingResponseBody> export(UserPrincipal u, @PathVariable long p, @RequestBody Body body) {
        ExportSpec spec = new ExportSpec(p, body.type(), body.itemIds(), body.columns(), body.widths(), body.baselineId(), body.compare(),
                body.conditions());
        XlsxExporter.Plan plan = exporter.plan(spec); // every 4xx is decided here, before the stream starts
        return file(plan.fileName(), out -> exporter.write(out, spec, plan));
    }

    @PostMapping("/api/projects/{p}/trace-matrix/export")
    ResponseEntity<StreamingResponseBody> matrix(@PathVariable long p, @RequestBody TraceMatrixExporter.Request body) {
        TraceMatrixExporter.Plan plan = matrixExporter.plan(p, body); // every 4xx is decided here, before the stream starts
        return file(plan.fileName(), out -> matrixExporter.write(out, plan));
    }

    /** A GET, so the page can hand the address to the browser's download ({@code week} and {@code biz} as the report reads them). */
    @GetMapping("/api/projects/{p}/status/weekly/export")
    ResponseEntity<StreamingResponseBody> weekly(@PathVariable long p,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate week,
            @RequestParam(required = false) List<Long> biz) {
        WeeklyExporter.Plan plan = weeklyExporter.plan(p, week, biz); // every 4xx is decided here, before the stream starts
        return file(plan.fileName(), out -> weeklyExporter.write(out, plan));
    }

    /** The 현황 under the page's 업무, 현행 시스템 and 비교 기준, as a GET for the browser's download. */
    @GetMapping("/api/projects/{p}/status/export")
    ResponseEntity<StreamingResponseBody> status(@PathVariable long p, @RequestParam(required = false) List<Long> biz,
            @RequestParam(required = false) Long system, @RequestParam(required = false) String compare) {
        StatusExporter.Plan plan = statusExporter.plan(p, biz, system, compare); // every 4xx is decided here, before the stream starts
        return file(plan.fileName(), out -> statusExporter.write(out, plan));
    }

    private static ResponseEntity<StreamingResponseBody> file(String name, StreamingResponseBody body) {
        return ResponseEntity.ok()
                .header("Content-Disposition", ContentDisposition.header(name, false))
                .header("Cache-Control", "no-store")
                .contentType(XLSX)
                .body(body);
    }
}
