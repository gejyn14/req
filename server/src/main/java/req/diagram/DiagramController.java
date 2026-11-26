package req.diagram;

import java.util.List;
import java.util.Map;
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
import req.meta.ItemType;

/** 논리 ERD and 물리 ERD over REST. Reading is open to everyone signed in. */
@RestController
public class DiagramController {

    record NewDiagram(ItemType type, String name, Long bizId) {}

    record Rename(String name) {}

    record Nodes(List<NodeState> nodes) {}

    record Placed(List<NodeView> nodes) {}

    record NewBox(String name, String code, double x, double y) {}

    private final DiagramService diagrams;

    public DiagramController(DiagramService diagrams) {
        this.diagrams = diagrams;
    }

    /** The named diagrams of the type; each 업무's own view is opened by its 업무. */
    @GetMapping("/api/projects/{p}/diagrams")
    List<Diagram> named(@PathVariable long p, @RequestParam ItemType type) {
        return diagrams.named(p, type);
    }

    @PostMapping("/api/projects/{p}/diagrams")
    Diagram create(UserPrincipal u, @PathVariable long p, @RequestBody NewDiagram b) {
        return diagrams.create(u, p, b.type(), b.name(), b.bizId());
    }

    /** The 업무's own view of the type; its id is null while nobody has arranged it. */
    @GetMapping("/api/projects/{p}/diagrams/biz/{bizId}")
    Diagram bizView(@PathVariable long p, @PathVariable long bizId, @RequestParam ItemType type) {
        return diagrams.bizView(p, type, bizId);
    }

    @GetMapping("/api/projects/{p}/diagrams/biz/{bizId}/payload")
    DiagramPayload bizPayload(@PathVariable long p, @PathVariable long bizId, @RequestParam ItemType type) {
        return diagrams.bizPayload(p, type, bizId);
    }

    /** Stores the 업무 view's row before the first write to it; the same row on every call. */
    @PostMapping("/api/projects/{p}/diagrams/biz/{bizId}")
    Diagram storeBizView(UserPrincipal u, @PathVariable long p, @PathVariable long bizId, @RequestParam ItemType type) {
        return diagrams.storeBizView(u, p, type, bizId);
    }

    @GetMapping("/api/diagrams/{id}")
    DiagramPayload get(@PathVariable long id) {
        return diagrams.payload(id);
    }

    @PatchMapping("/api/diagrams/{id}")
    Diagram rename(UserPrincipal u, @PathVariable long id, @RequestBody Rename b) {
        return diagrams.rename(u, id, b.name());
    }

    @DeleteMapping("/api/diagrams/{id}")
    Map<String, Object> delete(UserPrincipal u, @PathVariable long id) {
        diagrams.delete(u, id);
        return Map.of("ok", true);
    }

    @PutMapping("/api/diagrams/{id}/nodes")
    Placed place(UserPrincipal u, @PathVariable long id, @RequestBody Nodes b) {
        return new Placed(diagrams.place(u, id, b.nodes()));
    }

    @PostMapping("/api/diagrams/{id}/items")
    DiagramService.BoxView addBox(UserPrincipal u, @PathVariable long id, @RequestBody NewBox b) {
        return diagrams.addBox(u, id, b.name(), b.code(), b.x(), b.y());
    }
}
