package req.project;

import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** Projects for every signed-in user; the rest is administrator-only (enforced by the /api/admin rule). */
@RestController
public class ProjectController {

    public record CreateProject(String code, String name, Long copyTemplatesFrom) {}
    public record CreateBiz(String code, String name) {}
    public record PatchBiz(String name, Boolean active) {}
    public record NameBody(String name) {}
    public record AssignBiz(Set<Long> bizIds) {}

    private final ProjectService service;

    public ProjectController(ProjectService service) {
        this.service = service;
    }

    @GetMapping("/api/projects")
    List<ProjectView> projects() {
        return service.projects();
    }

    /** The active 업무 of the project, for the filter every user sees. */
    @GetMapping("/api/projects/{p}/biz")
    List<BizView> activeBiz(@PathVariable long p) {
        return service.biz(p).stream().filter(BizView::active).toList();
    }

    public record SystemRef(long id, String name, String sortKey) {}

    /** The project's 현행 시스템, for every signed-in user (names in grids and pickers). */
    @GetMapping("/api/projects/{p}/systems")
    List<SystemRef> projectSystems(@PathVariable long p) {
        return service.systems(p).stream().map(s -> new SystemRef(s.id(), s.name(), s.sortKey())).toList();
    }

    @PostMapping("/api/admin/projects")
    Map<String, Object> createProject(@RequestBody CreateProject body) {
        return Map.of("id", service.createProject(body.code(), body.name(), body.copyTemplatesFrom()));
    }

    @GetMapping("/api/admin/projects/{p}/biz")
    List<BizView> biz(@PathVariable long p) {
        return service.biz(p);
    }

    @PostMapping("/api/admin/projects/{p}/biz")
    BizView createBiz(@PathVariable long p, @RequestBody CreateBiz body) {
        return service.createBiz(p, body.code(), body.name());
    }

    @PatchMapping("/api/admin/projects/{p}/biz/{id}")
    BizView patchBiz(@PathVariable long p, @PathVariable long id, @RequestBody PatchBiz body) {
        return service.updateBiz(p, id, body.name(), body.active());
    }

    @GetMapping("/api/admin/projects/{p}/systems")
    List<SystemView> systems(@PathVariable long p) {
        return service.systems(p);
    }

    @PostMapping("/api/admin/projects/{p}/systems")
    SystemView createSystem(@PathVariable long p, @RequestBody NameBody body) {
        return service.createSystem(p, body.name());
    }

    @PatchMapping("/api/admin/projects/{p}/systems/{id}")
    SystemView renameSystem(@PathVariable long p, @PathVariable long id, @RequestBody NameBody body) {
        return service.renameSystem(p, id, body.name());
    }

    @GetMapping("/api/admin/projects/{p}/user-biz")
    Map<Long, List<Long>> userBiz(@PathVariable long p) {
        return service.userBiz(p);
    }

    @PutMapping("/api/admin/users/{id}/biz")
    Map<String, Object> assign(@PathVariable long id, @RequestBody AssignBiz body) {
        service.assignBiz(id, body.bizIds() == null ? Set.of() : body.bizIds());
        return Map.of("bizIds", body.bizIds() == null ? Set.of() : body.bizIds());
    }
}
