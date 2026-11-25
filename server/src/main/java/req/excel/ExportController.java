package req.excel;

import java.util.List;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import req.attachment.ContentDisposition;
import req.auth.UserPrincipal;
import req.meta.ItemType;

/** Lists and the 요구사항추적표 as xlsx, for every signed-in role. The workbook is written straight to the response. */
@RestController
public class ExportController {

    private static final MediaType XLSX = MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");

    /** The request body: an {@link ExportSpec} without the project, which the path gives. */
    record Body(ItemType type, List<Long> itemIds, List<String> columns, Map<String, Integer> widths, Long baselineId) {}

    private final XlsxExporter exporter;
    private final TraceMatrixExporter matrixExporter;

    public ExportController(XlsxExporter exporter, TraceMatrixExporter matrixExporter) {
        this.exporter = exporter;
        this.matrixExporter = matrixExporter;
    }

    @PostMapping("/api/projects/{p}/export")
    ResponseEntity<StreamingResponseBody> export(UserPrincipal u, @PathVariable long p, @RequestBody Body body) {
        ExportSpec spec = new ExportSpec(p, body.type(), body.itemIds(), body.columns(), body.widths(), body.baselineId());
        XlsxExporter.Plan plan = exporter.plan(spec); // every 4xx is decided here, before the stream starts
        return file(plan.fileName(), out -> exporter.write(out, spec, plan));
    }

    @PostMapping("/api/projects/{p}/trace-matrix/export")
    ResponseEntity<StreamingResponseBody> matrix(@PathVariable long p, @RequestBody TraceMatrixExporter.Request body) {
        TraceMatrixExporter.Plan plan = matrixExporter.plan(p, body); // every 4xx is decided here, before the stream starts
        return file(plan.fileName(), out -> matrixExporter.write(out, plan));
    }

    private static ResponseEntity<StreamingResponseBody> file(String name, StreamingResponseBody body) {
        return ResponseEntity.ok()
                .header("Content-Disposition", ContentDisposition.header(name, false))
                .header("Cache-Control", "no-store")
                .contentType(XLSX)
                .body(body);
    }
}
