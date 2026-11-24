package req.view;

import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import tools.jackson.databind.JsonNode;

/** Saved grid views of one item type (see {@link ViewService} for who may change what). */
@RestController
public class ViewController {

    /** {@code bizId} null = a personal view. */
    public record NewView(String name, Long bizId, JsonNode config) {}
    /** Absent parts stay as they are. */
    public record PatchView(String name, JsonNode config) {}

    private final ViewService service;

    public ViewController(ViewService service) {
        this.service = service;
    }

    @GetMapping("/api/projects/{p}/views")
    List<SavedView> list(UserPrincipal u, @PathVariable long p, @RequestParam ItemType type) {
        return service.list(u, p, type);
    }

    @PostMapping("/api/projects/{p}/views")
    SavedView create(UserPrincipal u, @PathVariable long p, @RequestParam ItemType type, @RequestBody NewView b) {
        return service.create(u, p, type, b.name(), b.bizId(), b.config());
    }

    @PatchMapping("/api/views/{id}")
    SavedView update(UserPrincipal u, @PathVariable long id, @RequestBody PatchView b) {
        return service.update(u, id, b.name(), b.config());
    }

    @DeleteMapping("/api/views/{id}")
    Map<String, Object> delete(UserPrincipal u, @PathVariable long id) {
        service.delete(u, id);
        return Map.of("deleted", id);
    }
}
