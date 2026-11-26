package req.sync;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.EventListener;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.TextMessage;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.diagram.Diagram;
import req.diagram.DiagramChangedEvent;
import req.diagram.DiagramService;
import req.project.Permissions;
import tools.jackson.databind.JsonNode;

/**
 * Who has which diagram open, and the two things they share: a box being dragged, relayed to the diagram's other
 * sockets as it moves and stored nowhere, and each stored change of its nodes after commit ({@link DiagramChangedEvent}).
 * The drag that ends a move says so ({@code end}); the mover stores the place it ended at over REST.
 *
 * <p>A socket's diagram is read once when it subscribes: its type and 업무 decide who may drag in it, against the user
 * as they are at each message.
 */
@Component
public class DiagramHub {

    static final int MAX_DRAG_NODES = DiagramService.MAX_NODES;
    private static final Logger log = LoggerFactory.getLogger(DiagramHub.class);

    /** One drag position as relayed. */
    public record DragNode(long item, double x, double y) {}

    private final DiagramService diagrams;
    private final Permissions permissions;
    private final SyncMessages messages;
    private final ConcurrentHashMap<Long, Set<Outbound>> subscribers = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Outbound, Map<Long, Diagram>> bySocket = new ConcurrentHashMap<>();

    public DiagramHub(DiagramService diagrams, Permissions permissions, SyncMessages messages) {
        this.diagrams = diagrams;
        this.permissions = permissions;
        this.messages = messages;
    }

    void subscribe(Outbound out, long diagramId) {
        Diagram d = diagrams.find(diagramId).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "다이어그램을 찾을 수 없습니다."));
        bySocket.computeIfAbsent(out, o -> new ConcurrentHashMap<>()).put(diagramId, d);
        subscribers.computeIfAbsent(diagramId, k -> ConcurrentHashMap.newKeySet()).add(out);
        if (out.isClosed()) remove(out); // closed meanwhile: its remove may have run before the put
    }

    void unsubscribe(Outbound out, long diagramId) {
        Map<Long, Diagram> mine = bySocket.get(out);
        if (mine != null) mine.remove(diagramId);
        leave(out, diagramId);
    }

    void remove(Outbound out) {
        Map<Long, Diagram> mine = bySocket.remove(out);
        if (mine != null) mine.keySet().forEach(id -> leave(out, id));
    }

    /** Relays a drag to the diagram's other sockets; only someone who may arrange the diagram drags in it. */
    void drag(Outbound out, UserPrincipal u, long diagramId, JsonNode nodes, boolean end) {
        Map<Long, Diagram> mine = bySocket.get(out);
        Diagram d = mine == null ? null : mine.get(diagramId);
        if (d == null) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_MESSAGE", "열지 않은 다이어그램입니다.");
        if (!diagrams.canArrange(u, d)) throw Permissions.forbidden();
        List<DragNode> parsed = parse(nodes);
        TextMessage m = messages.drag(diagramId, u.id(), u.displayName(), PresenceTracker.color(u.id()), parsed, end);
        Set<Outbound> s = subscribers.get(diagramId);
        if (s != null) for (Outbound o : s) if (o != out) o.send(m);
    }

    @EventListener
    public void onDiagram(DiagramChangedEvent e) {
        try {
            Set<Outbound> s = subscribers.get(e.diagramId());
            if (s == null || s.isEmpty()) return;
            TextMessage m = messages.diagram(e);
            for (Outbound o : s) o.send(m);
        } catch (RuntimeException ex) {
            log.error("Could not broadcast the change of diagram {} in project {}", e.diagramId(), e.projectId(), ex);
        }
    }

    private void leave(Outbound out, long diagramId) {
        subscribers.computeIfPresent(diagramId, (k, set) -> {
            set.remove(out);
            return set.isEmpty() ? null : set;
        });
    }

    private static List<DragNode> parse(JsonNode nodes) {
        if (nodes == null || !nodes.isArray() || nodes.isEmpty() || nodes.size() > MAX_DRAG_NODES) throw invalidNodes();
        List<DragNode> out = new ArrayList<>(nodes.size());
        for (JsonNode n : nodes) {
            JsonNode item = n.path("item"), x = n.path("x"), y = n.path("y");
            if (!item.isIntegralNumber() || !item.canConvertToLong() || !x.isNumber() || !y.isNumber()) throw invalidNodes();
            double xv = x.asDouble(), yv = y.asDouble();
            if (!Double.isFinite(xv) || !Double.isFinite(yv)) throw invalidNodes();
            out.add(new DragNode(item.asLong(), xv, yv));
        }
        return out;
    }

    private static ApiException invalidNodes() {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_MESSAGE", "nodes 형식이 올바르지 않습니다.");
    }
}
