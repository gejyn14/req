package req.matrix;

import java.time.Clock;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import req.common.GzipJson;
import req.common.SharedReads;
import req.template.TemplateService;
import tools.jackson.databind.json.JsonMapper;

/**
 * The 요구사항추적표, built for the whole project on each request from one snapshot (P6). Requests for one project that
 * overlap share one build and one gzip of its JSON ({@link SharedReads}), as list loads do.
 */
@Service
public class TraceMatrixService {

    private static final Logger log = LoggerFactory.getLogger(TraceMatrixService.class);

    private final MatrixRepository repo;
    private final TemplateService templates;
    private final Clock clock;
    private final JsonMapper json;
    private final SharedReads<Long, GzipJson> builds = new SharedReads<>();

    TraceMatrixService(MatrixRepository repo, TemplateService templates, Clock clock, JsonMapper json) {
        this.repo = repo;
        this.templates = templates;
        this.clock = clock;
        this.json = json;
    }

    public TraceMatrixView view(long projectId) {
        var at = clock.instant();
        MatrixSource s = repo.load(projectId, templates.required(projectId));
        long t0 = System.nanoTime();
        TraceMatrixView v = TraceMatrixBuilder.build(at, s);
        log.debug("trace-matrix {}: build {} ms ({} rows, {} items named)", projectId, MatrixRepository.ms(t0, System.nanoTime()), v.rows().size(),
                v.items().size());
        return v;
    }

    public GzipJson gzipJson(long projectId) {
        return builds.get(projectId, () -> {
            TraceMatrixView v = view(projectId);
            long t0 = System.nanoTime();
            GzipJson out = GzipJson.of(json, v);
            log.debug("trace-matrix {}: json and gzip {} ms ({} bytes gzipped)", projectId, MatrixRepository.ms(t0, System.nanoTime()),
                    out.gzip().length);
            return out;
        });
    }
}
