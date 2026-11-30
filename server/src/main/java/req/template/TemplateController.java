package req.template;

import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;
import req.meta.FieldType;
import req.meta.ItemType;

/**
 * Reading is open to every signed-in user; changes live under /api/admin, by the capability each names (TemplateService),
 * except a 업무's own added columns (열 추가 in the grid), which ADMIN and the BA of that 업무 change under /biz-fields.
 */
@RestController
public class TemplateController {

    /** {@code help}: the 칸 설명, absent = none. */
    public record NewField(String label, FieldType type, Map<String, Object> options, boolean required, Long bizId, String help) {}
    /** {@code help} absent = kept, blank = cleared. */
    public record PatchField(String label, Map<String, Object> options, boolean required, String help) {}
    /** {@code required} absent = false. */
    public record NewBizField(String label, FieldType type, Map<String, Object> options, Boolean required, String help) {}
    /** {@code options} or {@code required} absent = kept; the type changes on its own ({@code /type}). */
    public record PatchBizField(String label, Map<String, Object> options, Boolean required, String help) {}
    /** {@code options} may be left out to keep the current ones. */
    public record ChangeType(FieldType fieldType, Map<String, Object> options) {}
    public record Hidden(long bizId, Set<String> keys) {}
    public record Statuses(List<String> statuses) {}
    public record Order(List<String> keys) {}
    /** {@code types} absent: every type. */
    public record CopyFrom(long from, long to, Set<ItemType> types) {}

    private static final String ADMIN = "/api/admin/projects/{p}/templates/{type}";
    private static final String BIZ = "/api/projects/{p}/templates/{type}/biz-fields";
    private static final String COPIES = "/api/admin/projects/{p}/template-copies";

    private final TemplateService service;
    private final TemplateCopies copies;

    public TemplateController(TemplateService service, TemplateCopies copies) {
        this.service = service;
        this.copies = copies;
    }

    /** {@code biz} empty or absent means 전체: project-wide fields only. */
    @GetMapping("/api/projects/{p}/templates/{type}")
    ResolvedTemplate get(@PathVariable long p, @PathVariable ItemType type, @RequestParam(required = false) Long biz) {
        return service.resolve(p, type, biz);
    }

    @GetMapping(ADMIN + "/overrides")
    TemplateService.Overrides overrides(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @RequestParam long biz) {
        return service.overrides(u, p, type, biz);
    }

    @PostMapping(ADMIN + "/fields")
    FieldDef add(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @RequestBody NewField b) {
        return service.addField(u, p, type, b.label(), b.type(), b.options(), b.required(), b.bizId(), b.help());
    }

    @PatchMapping(ADMIN + "/fields/{key}")
    FieldDef patch(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @PathVariable String key, @RequestBody PatchField b) {
        return service.updateField(u, p, type, key, b.label(), b.options(), b.required(), b.help());
    }

    @PostMapping(ADMIN + "/fields/{key}/type")
    FieldDef changeType(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @PathVariable String key,
            @RequestBody ChangeType b) {
        return service.changeType(u, p, type, key, b.fieldType(), b.options());
    }

    @DeleteMapping(ADMIN + "/fields/{key}")
    Map<String, Object> delete(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @PathVariable String key) {
        service.deleteField(u, p, type, key);
        return Map.of("deleted", key);
    }

    @PostMapping(BIZ)
    FieldDef addBiz(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @RequestParam long biz, @RequestBody NewBizField b) {
        return service.addBizField(u, p, type, biz, b.label(), b.type(), b.options(), Boolean.TRUE.equals(b.required()), b.help());
    }

    /** {@code biz}, when given, must be the field's 업무. */
    @PatchMapping(BIZ + "/{key}")
    FieldDef patchBiz(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @PathVariable String key,
            @RequestParam(required = false) Long biz, @RequestBody PatchBizField b) {
        return service.updateBizField(u, p, type, biz, key, b.label(), b.options(), b.required(), b.help());
    }

    /** Only to a type that keeps every value: TEXT to LONG_TEXT, SELECT to MULTI_SELECT. */
    @PostMapping(BIZ + "/{key}/type")
    FieldDef changeBizType(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @PathVariable String key,
            @RequestParam(required = false) Long biz, @RequestBody ChangeType b) {
        return service.changeBizFieldType(u, p, type, biz, key, b.fieldType());
    }

    @DeleteMapping(BIZ + "/{key}")
    Map<String, Object> deleteBiz(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @PathVariable String key,
            @RequestParam(required = false) Long biz) {
        service.deleteBizField(u, p, type, biz, key);
        return Map.of("deleted", key);
    }

    @PutMapping(ADMIN + "/hidden")
    Map<String, Object> hidden(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @RequestBody Hidden b) {
        service.setHidden(u, p, type, b.bizId(), b.keys() == null ? Set.of() : b.keys());
        return Map.of("ok", true);
    }

    @PutMapping(ADMIN + "/statuses")
    Map<String, Object> statuses(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @RequestBody Statuses b) {
        service.setStatuses(u, p, type, b.statuses());
        return Map.of("ok", true);
    }

    @PutMapping(ADMIN + "/order")
    Map<String, Object> order(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @RequestBody Order b) {
        service.reorder(u, p, type, b.keys() == null ? List.of() : b.keys());
        return Map.of("ok", true);
    }

    @GetMapping(COPIES + "/preview")
    List<TemplateCopies.TypeChange> copyPreview(UserPrincipal u, @PathVariable long p, @RequestParam long from, @RequestParam long to) {
        return copies.preview(u, p, from, to);
    }

    @PostMapping(COPIES)
    TemplateCopies.Copy copy(UserPrincipal u, @PathVariable long p, @RequestBody CopyFrom b) {
        return copies.copy(u, p, b.from(), b.to(), b.types() == null ? EnumSet.allOf(ItemType.class) : b.types());
    }

    /** The copies into {@code biz}, newest first. */
    @GetMapping(COPIES)
    List<TemplateCopies.Copy> copyHistory(UserPrincipal u, @PathVariable long p, @RequestParam long biz) {
        return copies.list(u, p, biz);
    }

    /** What the undo would take off the 업무's lists, and how many items hold a value there: asked before it. */
    @GetMapping(COPIES + "/{id}/undo")
    TemplateCopies.UndoAsk undoAsk(UserPrincipal u, @PathVariable long p, @PathVariable long id) {
        return copies.undoAsk(u, p, id);
    }

    @PostMapping(COPIES + "/{id}/undo")
    TemplateCopies.Copy undoCopy(UserPrincipal u, @PathVariable long p, @PathVariable long id) {
        return copies.undo(u, p, id);
    }
}
