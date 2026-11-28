package req.link;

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

/** Links and 연결 보기 over REST. Reading is open to everyone signed in. */
@RestController
public class LinkController {

    /** Request body of PATCH /api/links/{id}. */
    record AttrsBody(Map<String, Object> attrs) {}

    private final LinkService links;
    private final TraceService traces;

    public LinkController(LinkService links, TraceService traces) {
        this.links = links;
        this.traces = traces;
    }

    @PostMapping("/api/links")
    LinkView add(UserPrincipal u, @RequestBody NewLink b) {
        return links.add(u, b.type(), b.fromId(), b.toId(), b.attrs());
    }

    @PatchMapping("/api/links/{id}")
    LinkView update(UserPrincipal u, @PathVariable long id, @RequestBody AttrsBody b) {
        return links.updateAttrs(u, id, b.attrs());
    }

    @DeleteMapping("/api/links/{id}")
    Map<String, Object> remove(UserPrincipal u, @PathVariable long id) {
        links.remove(u, id);
        return Map.of("ok", true);
    }

    @GetMapping("/api/items/{id}/links")
    LinkSet forItem(@PathVariable long id) {
        return links.forItem(id);
    }

    /** What the item's 산출물 use and it does not link yet, to link too (its 연결 tab). */
    @GetMapping("/api/items/{id}/links/used")
    List<LinkRepository.UsedBy> used(@PathVariable long id) {
        return links.usedByTargets(id);
    }

    @GetMapping("/api/items/{id}/links/mine")
    Map<String, List<Long>> mine(UserPrincipal u, @PathVariable long id) {
        return Map.of("ids", links.madeBy(u, id));
    }

    /** {@code depth} 0 (the default) walks all the way. */
    @GetMapping("/api/items/{id}/trace")
    Trace trace(@PathVariable long id, @RequestParam(defaultValue = "0") int depth) {
        return traces.trace(id, depth);
    }
}
