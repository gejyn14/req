package req.matrix;

import java.util.List;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;

/** The 누락 점검's bulk actions over REST ({@link GapActions}). */
@RestController
class GapController {

    record LinkBody(Long reqId, List<Long> itemIds) {}

    record SetAsideBody(List<Long> itemIds, String reason) {}

    record UndoBody(List<Long> itemIds) {}

    private final GapActions actions;

    GapController(GapActions actions) {
        this.actions = actions;
    }

    @PostMapping("/api/projects/{p}/gaps/link")
    GapActions.Linked link(UserPrincipal u, @PathVariable long p, @RequestBody LinkBody b) {
        return actions.link(u, p, b.reqId(), b.itemIds());
    }

    @PostMapping("/api/projects/{p}/not-applicable")
    GapActions.Changed setAside(UserPrincipal u, @PathVariable long p, @RequestBody SetAsideBody b) {
        return actions.setAside(u, p, b.itemIds(), b.reason());
    }

    @PostMapping("/api/projects/{p}/not-applicable/undo")
    GapActions.Changed undo(UserPrincipal u, @PathVariable long p, @RequestBody UndoBody b) {
        return actions.undo(u, p, b.itemIds());
    }
}
