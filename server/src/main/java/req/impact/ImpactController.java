package req.impact;

import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;

/** 영향확인 of one item over REST. The reasons come with the item's FlowView; the list counts with its ListPayload. */
@RestController
public class ImpactController {

    private final ImpactService impact;

    public ImpactController(ImpactService impact) {
        this.impact = impact;
    }

    /** 확인: clears every open flag of the item; the reasons left (none) and whether the user may clear. */
    @PostMapping("/api/items/{id}/impact/ack")
    ImpactView acknowledge(UserPrincipal u, @PathVariable long id) {
        return impact.acknowledge(u, id);
    }

    /**
     * The bell's 확인 of one 영향확인 대기 group: clears the flags the source raised on the caller's own items, each as its
     * 확인 would; how many were cleared and how many the caller may not clear.
     */
    @PostMapping("/api/impact/sources/{sourceId}/ack")
    ImpactService.SourceAck acknowledgeSource(UserPrincipal u, @PathVariable long sourceId) {
        return impact.acknowledgeSource(u, sourceId);
    }

    /** The item's open flags, for a store of one item (a list has them in its payload). */
    @GetMapping("/api/items/{id}/impact-count")
    Map<String, Integer> count(@PathVariable long id) {
        return Map.of("count", impact.count(id));
    }
}
