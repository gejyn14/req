package req.template;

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

/** Reading is open to every signed-in user; changes live under /api/admin (ADMIN only). */
@RestController
public class TemplateController {

    public record NewField(String label, FieldType type, Map<String, Object> options, boolean required, Long bizId) {}
    public record PatchField(String label, Map<String, Object> options, boolean required) {}
    /** {@code options} may be left out to keep the current ones. */
    public record ChangeType(FieldType fieldType, Map<String, Object> options) {}
    public record Hidden(long bizId, Set<String> keys) {}
    public record Statuses(List<String> statuses) {}
    public record Order(List<String> keys) {}

    private static final String ADMIN = "/api/admin/projects/{p}/templates/{type}";

    private final TemplateService service;

    public TemplateController(TemplateService service) {
        this.service = service;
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
        return service.addField(u, p, type, b.label(), b.type(), b.options(), b.required(), b.bizId());
    }

    @PatchMapping(ADMIN + "/fields/{key}")
    FieldDef patch(UserPrincipal u, @PathVariable long p, @PathVariable ItemType type, @PathVariable String key, @RequestBody PatchField b) {
        return service.updateField(u, p, type, key, b.label(), b.options(), b.required());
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
}
