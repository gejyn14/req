package req.baseline;

import java.util.List;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.template.ResolvedTemplate;

/** 기준선: every role reads them; only ADMIN takes and deletes one. The list export takes {@code baselineId} (req.excel). */
@RestController
public class BaselineController {

    record NewBaseline(String name) {}

    private final BaselineService baselines;

    BaselineController(BaselineService baselines) {
        this.baselines = baselines;
    }

    /** Newest first. */
    @GetMapping("/api/projects/{p}/baselines")
    List<BaselineView> list(@PathVariable long p) {
        return baselines.list(p);
    }

    @PostMapping("/api/projects/{p}/baselines")
    BaselineView create(UserPrincipal u, @PathVariable long p, @RequestBody NewBaseline body) {
        return baselines.create(u, p, body.name());
    }

    @DeleteMapping("/api/projects/{p}/baselines/{b}")
    ResponseEntity<Void> delete(UserPrincipal u, @PathVariable long p, @PathVariable long b) {
        baselines.delete(u, p, b);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/api/projects/{p}/baselines/{b}/items")
    BaselineList items(@PathVariable long p, @PathVariable long b, @RequestParam ItemType type) {
        return baselines.items(p, b, type);
    }

    /** The template of the type as of the baseline, as the items of {@code biz} (none: 전체) saw it. */
    @GetMapping("/api/projects/{p}/baselines/{b}/templates/{type}")
    ResolvedTemplate template(@PathVariable long p, @PathVariable long b, @PathVariable ItemType type,
            @RequestParam(required = false) Long biz) {
        return baselines.template(p, b, type, biz);
    }

    @GetMapping("/api/items/{id}/baseline-diff")
    BaselineDiff diff(@PathVariable long id, @RequestParam long baseline) {
        return baselines.diff(id, baseline);
    }
}
