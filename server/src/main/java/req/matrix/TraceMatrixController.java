package req.matrix;

import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/** The 요구사항추적표 over REST: read-only, open to everyone signed in. */
@RestController
class TraceMatrixController {

    private final TraceMatrixService matrices;

    TraceMatrixController(TraceMatrixService matrices) {
        this.matrices = matrices;
    }

    /** A {@link TraceMatrixView}, gzipped when the client takes it. */
    @GetMapping("/api/projects/{p}/trace-matrix")
    ResponseEntity<byte[]> matrix(@PathVariable long p, @RequestHeader(value = HttpHeaders.ACCEPT_ENCODING, required = false) String encodings) {
        return matrices.gzipJson(p).response(encodings);
    }
}
