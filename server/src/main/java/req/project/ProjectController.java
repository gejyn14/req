package req.project;

import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import req.auth.Capability;
import req.auth.UserPrincipal;
import req.auth.UserService;
import req.common.ApiException;

/**
 * Projects for every signed-in user. Under /api/admin: 업무 ({@link Capability#ADD_BIZ}), registering a team
 * ({@link Capability#REGISTER_TEAM}: any 업무's name, and who works in it) and the project's own settings
 * ({@link Capability#PROJECT_SETTINGS}).
 */
@RestController
public class ProjectController {

    public record CreateProject(String code, String name, Long copyTemplatesFrom) {}
    /** {@code parentId} null: at the top. {@code index}: the place among its siblings, absent for last. A blank code is made. */
    public record CreateBiz(String code, String name, Long parentId, Integer index) {}
    /** A pasted outline: its first level goes under {@code parentId} at {@code index}. */
    public record CreateBizTree(Long parentId, Integer index, List<ProjectService.NewBiz> nodes) {}
    public record PatchBiz(String code, String name, Boolean active) {}
    public record MoveBiz(Long parentId, Integer index) {}
    public record NameBody(String name) {}
    public record AssignBiz(Set<Long> bizIds) {}

    private final ProjectService service;
    private final UserService users;

    public ProjectController(ProjectService service, UserService users) {
        this.service = service;
        this.users = users;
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

    public record HiddenTypes(List<String> types) {}

    /** The lists the project leaves out of the menu: all of them, as now kept. */
    @PutMapping("/api/admin/projects/{p}/hidden-types")
    List<String> hideTypes(UserPrincipal me, @PathVariable long p, @RequestBody HiddenTypes body) {
        me.require(Capability.PROJECT_SETTINGS);
        return service.hideTypes(p, body.types() == null ? List.of() : body.types());
    }

    public record RemindDays(Integer days) {}

    /** 다시 알림's days, as now kept; 0 is off. */
    @PutMapping("/api/admin/projects/{p}/remind-days")
    Map<String, Object> remindDays(UserPrincipal me, @PathVariable long p, @RequestBody RemindDays body) {
        me.require(Capability.PROJECT_SETTINGS);
        if (body.days() == null) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "일수를 입력하세요.");
        return Map.of("days", service.setRemindDays(p, body.days()));
    }

    @PostMapping("/api/admin/projects")
    Map<String, Object> createProject(UserPrincipal me, @RequestBody CreateProject body) {
        me.require(Capability.PROJECT_SETTINGS);
        return Map.of("id", service.createProject(body.code(), body.name(), body.copyTemplatesFrom()));
    }

    @GetMapping("/api/admin/projects/{p}/biz")
    List<BizView> biz(UserPrincipal me, @PathVariable long p) {
        me.require(Capability.ADD_BIZ);
        return service.biz(p);
    }

    /**
     * One who does not register teams (a BA) adds at the top, and is given the 업무 they make there so they write in it at
     * once, or under an 업무 they have.
     */
    @PostMapping("/api/admin/projects/{p}/biz")
    BizView createBiz(UserPrincipal me, @PathVariable long p, @RequestBody CreateBiz body) {
        me.require(Capability.ADD_BIZ);
        requireHeld(me, body.parentId(), "맡은 업무 아래에만 업무를 추가할 수 있습니다.", true);
        return service.createBiz(p, body.parentId(), body.index(), body.code(), body.name(), me.role().can(Capability.REGISTER_TEAM) ? null : me.id());
    }

    /** An outline pasted in, made at once under the rules of {@link #createBiz}. */
    @PostMapping("/api/admin/projects/{p}/biz/tree")
    List<BizView> createBizTree(UserPrincipal me, @PathVariable long p, @RequestBody CreateBizTree body) {
        me.require(Capability.ADD_BIZ);
        requireHeld(me, body.parentId(), "맡은 업무 아래에만 업무를 추가할 수 있습니다.", true);
        return service.createTree(p, body.parentId(), body.index(), body.nodes(), me.role().can(Capability.REGISTER_TEAM) ? null : me.id());
    }

    /**
     * A 업무's code and name are the team's: any 업무 by {@link Capability#REGISTER_TEAM}, else only one the user has
     * (assigned, or under one assigned). Whether it is in use is the project's.
     */
    @PatchMapping("/api/admin/projects/{p}/biz/{id}")
    BizView patchBiz(UserPrincipal me, @PathVariable long p, @PathVariable long id, @RequestBody PatchBiz body) {
        me.require(body.active() == null ? Capability.ADD_BIZ : Capability.PROJECT_SETTINGS);
        requireHeld(me, id, "맡은 업무의 이름만 바꿀 수 있습니다.", false);
        return service.updateBiz(p, id, body.code(), body.name(), body.active());
    }

    /** Another place in the tree: any 업무 anywhere by {@link Capability#REGISTER_TEAM}, else one the user has, within those they have. */
    @PostMapping("/api/admin/projects/{p}/biz/{id}/move")
    BizView moveBiz(UserPrincipal me, @PathVariable long p, @PathVariable long id, @RequestBody MoveBiz body) {
        me.require(Capability.ADD_BIZ);
        requireHeld(me, id, "맡은 업무만 옮길 수 있습니다.", false);
        requireHeld(me, body.parentId(), "맡은 업무 안에서만 옮길 수 있습니다.", false);
        return service.moveBiz(p, id, body.parentId(), body.index());
    }

    /** {@code bizId} null is the top: {@code top} says whether one without the power may use it. */
    private static void requireHeld(UserPrincipal me, Long bizId, String message, boolean top) {
        if (me.role().can(Capability.REGISTER_TEAM) || (bizId == null ? top : me.bizIds().contains(bizId))) return;
        throw new ApiException(HttpStatus.FORBIDDEN, "NOT_YOUR_BIZ", message);
    }

    @GetMapping("/api/admin/projects/{p}/systems")
    List<SystemView> systems(UserPrincipal me, @PathVariable long p) {
        me.require(Capability.REGISTER_TEAM);
        return service.systems(p);
    }

    @PostMapping("/api/admin/projects/{p}/systems")
    SystemView createSystem(UserPrincipal me, @PathVariable long p, @RequestBody NameBody body) {
        me.require(Capability.PROJECT_SETTINGS);
        return service.createSystem(p, body.name());
    }

    @PatchMapping("/api/admin/projects/{p}/systems/{id}")
    SystemView renameSystem(UserPrincipal me, @PathVariable long p, @PathVariable long id, @RequestBody NameBody body) {
        me.require(Capability.PROJECT_SETTINGS);
        return service.renameSystem(p, id, body.name());
    }

    @GetMapping("/api/admin/projects/{p}/user-biz")
    Map<Long, List<Long>> userBiz(UserPrincipal me, @PathVariable long p) {
        me.require(Capability.REGISTER_TEAM);
        return service.userBiz(p);
    }

    @PutMapping("/api/admin/users/{id}/biz")
    Map<String, Object> assign(UserPrincipal me, @PathVariable long id, @RequestBody AssignBiz body) {
        users.requireAssignable(me, id);
        service.assignBiz(id, body.bizIds() == null ? Set.of() : body.bizIds());
        return Map.of("bizIds", body.bizIds() == null ? Set.of() : body.bizIds());
    }
}
