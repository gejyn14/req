package req.flow;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;
import req.common.ApiException;

/** An item's workflow over REST, for every signed-in role; the rules are in {@link Flow} and {@link WorkflowService}. */
@RestController
public class FlowController {

    /** {@code seenStatus}: the status the user acted on, so a change in between answers 409 STALE. */
    record Act(String action, String text, String seenStatus) {}

    private final WorkflowService workflow;

    public FlowController(WorkflowService workflow) {
        this.workflow = workflow;
    }

    @GetMapping("/api/items/{id}/flow")
    FlowView view(UserPrincipal u, @PathVariable long id) {
        return workflow.view(u, id);
    }

    @PostMapping("/api/items/{id}/flow")
    FlowView act(UserPrincipal u, @PathVariable long id, @RequestBody Act b) {
        return workflow.act(u, id, action(b.action()), b.text(), b.seenStatus());
    }

    private static Action action(String name) {
        if (name != null) {
            for (Action a : Action.values()) if (a.name().equals(name)) return a;
        }
        throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_ACTION", "알 수 없는 동작입니다: " + name);
    }
}
