package req.baseline;

import java.util.List;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.template.ResolvedTemplate;

/**
 * 기준선 and their 단계: every role reads them; who takes or deletes one and keeps the 단계 list is a capability each
 * (BaselineService). The list export takes {@code baselineId} and {@code compare} (req.excel).
 */
@RestController
public class BaselineController {

    /** {@code bizIds}: the 업무 it keeps; none for every 업무. */
    record NewBaseline(String name, Long stageId, List<Long> bizIds) {}

    record StageName(String name) {}

    private final BaselineService baselines;
    private final BaselineChanges changes;

    BaselineController(BaselineService baselines, BaselineChanges changes) {
        this.baselines = baselines;
        this.changes = changes;
    }

    /** Newest first. */
    @GetMapping("/api/projects/{p}/baselines")
    List<BaselineView> list(@PathVariable long p) {
        return baselines.list(p);
    }

    @PostMapping("/api/projects/{p}/baselines")
    BaselineView create(UserPrincipal u, @PathVariable long p, @RequestBody NewBaseline body) {
        return baselines.create(u, p, body.name(), body.stageId(), body.bizIds());
    }

    @DeleteMapping("/api/projects/{p}/baselines/{b}")
    ResponseEntity<Void> delete(UserPrincipal u, @PathVariable long p, @PathVariable long b) {
        baselines.delete(u, p, b);
        return ResponseEntity.noContent().build();
    }

    /** {@code parent}: only that item's children. */
    @GetMapping("/api/projects/{p}/baselines/{b}/items")
    BaselineList items(@PathVariable long p, @PathVariable long b, @RequestParam ItemType type, @RequestParam(required = false) Long parent) {
        return baselines.items(p, b, type, parent);
    }

    /** The template of the type as of the baseline, as the items of {@code biz} (none: 전체) saw it. */
    @GetMapping("/api/projects/{p}/baselines/{b}/templates/{type}")
    ResolvedTemplate template(@PathVariable long p, @PathVariable long b, @PathVariable ItemType type,
            @RequestParam(required = false) Long biz) {
        return baselines.template(p, b, type, biz);
    }

    /** The item's document as the baseline kept it: Yjs updates to apply in order (req.doc.YProtocol#updates). */
    @GetMapping("/api/projects/{p}/baselines/{b}/documents/{id}")
    ResponseEntity<byte[]> document(@PathVariable long p, @PathVariable long b, @PathVariable long id) {
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_OCTET_STREAM).cacheControl(CacheControl.noStore())
                .body(baselines.documentState(p, b, id));
    }

    @GetMapping("/api/items/{id}/baseline-diff")
    BaselineDiff diff(@PathVariable long id, @RequestParam long baseline) {
        return baselines.diff(id, baseline);
    }

    /**
     * What changed in one list between two points: the list as of {@code at} (none: now) against {@code against} (none:
     * now). Every row added, removed or changed between them, and the rows of {@code against} that {@code at} lacks.
     */
    @GetMapping("/api/projects/{p}/baselines/changes")
    ListChanges changes(@PathVariable long p, @RequestParam ItemType type, @RequestParam(required = false) Long at,
            @RequestParam(required = false) Long against) {
        return changes.between(p, type, at, against);
    }

    /** 쓰는 것 변경 of each 프로그램 since {@code against} (none: the newest 설계 확정 기준선). */
    @GetMapping("/api/projects/{p}/baselines/used-changes")
    UsedChanges usedChanges(@PathVariable long p, @RequestParam(required = false) Long against) {
        return changes.usedChanges(p, against);
    }

    @GetMapping("/api/projects/{p}/baseline-stages")
    List<BaselineStage> stages(@PathVariable long p) {
        return baselines.stages(p);
    }

    @PostMapping("/api/projects/{p}/baseline-stages")
    BaselineStage addStage(UserPrincipal u, @PathVariable long p, @RequestBody StageName body) {
        return baselines.addStage(u, p, body.name());
    }

    @PutMapping("/api/projects/{p}/baseline-stages/{s}")
    BaselineStage renameStage(UserPrincipal u, @PathVariable long p, @PathVariable long s, @RequestBody StageName body) {
        return baselines.renameStage(u, p, s, body.name());
    }

    @DeleteMapping("/api/projects/{p}/baseline-stages/{s}")
    ResponseEntity<Void> deleteStage(UserPrincipal u, @PathVariable long p, @PathVariable long s) {
        baselines.deleteStage(u, p, s);
        return ResponseEntity.noContent().build();
    }
}
