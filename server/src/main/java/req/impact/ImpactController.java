package req.impact;

import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;
import req.common.ApiException;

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

    /** The kind of change whose rows "같은 내용 모두 확인" confirms. */
    record SameKind(String kind) {}

    /** What "같은 내용 모두 확인" from a row about the item would clear, asked before it does. */
    @GetMapping("/api/items/{id}/impact/same")
    ImpactService.SameRows sameKind(UserPrincipal u, @PathVariable long id, @RequestParam String kind) {
        return impact.sameKind(u, id, kind);
    }

    /**
     * "같은 내용 모두 확인" from a row about the item (the change in 영향확인 대기, or the item flagged): clears the caller's
     * open rows of one kind of change in the item's project; how many flags.
     */
    @PostMapping("/api/items/{id}/impact/same/ack")
    ImpactService.SourceAck acknowledgeKind(UserPrincipal u, @PathVariable long id, @RequestBody SameKind body) {
        if (body == null || body.kind() == null || body.kind().isBlank()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "BAD_REQUEST", "어떤 내용인지 알 수 없습니다.");
        }
        return impact.acknowledgeKind(u, id, body.kind());
    }

    /** The item's open flags, for a store of one item (a list has them in its payload). */
    @GetMapping("/api/items/{id}/impact-count")
    Map<String, Integer> count(@PathVariable long id) {
        return Map.of("count", impact.count(id));
    }
}
