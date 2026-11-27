package req.sync;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import req.diagram.Diagram;
import req.diagram.DiagramChangedEvent;
import req.inbox.NotificationView;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.link.LinkView;
import req.meta.ItemType;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The /ws wire format: JSON text frames, each with a {@code "t"} type. Reads client messages and builds server
 * messages, each serialized once into a {@link TextMessage} that can go to any number of sockets.
 *
 * <p>Order on the sender's socket: the sender receives the {@code items} broadcast of its own batch before the
 * {@code ack}; clients map temp ids on ack and dedupe by real id.
 */
@Component
public class SyncMessages {

    /** Sent when the HTTP session behind a socket ends (timeout, logout, new login) or its user can no longer sign in. */
    public static final CloseStatus SESSION_EXPIRED = new CloseStatus(4401, "session expired");

    /**
     * Any client message; fields a type does not use are null. {@code batch} stays a tree until a batch is handled, and so
     * do a focus's {@code item} and a drag's {@code nodes}, so a malformed one can be ignored or refused alone.
     */
    public record ClientMessage(String t, String build, Long project, ItemType type, Long parent, String op, JsonNode batch,
            JsonNode item, String field, Long diagram, JsonNode nodes, Boolean end) {}

    /** One user in a presence message. */
    public record PresenceUser(long id, String name, String color, Long item, String field) {}

    /** A user already shown who is now on another cell ({@code item == null}: in the list on no cell). */
    public record PresenceMove(long id, Long item, String field) {}

    private final JsonMapper json;
    private final TextMessage pong;

    public SyncMessages(JsonMapper json) {
        this.json = json;
        this.pong = message(Map.of("t", "pong"));
    }

    /** Throws when the text is not JSON or a field has the wrong type. */
    public ClientMessage parse(String text) {
        return json.readValue(text, ClientMessage.class);
    }

    public Batch batch(JsonNode node) {
        return json.treeToValue(node, Batch.class);
    }

    public TextMessage hello(String build, boolean reload, long userId, String name, String color) {
        var user = new LinkedHashMap<String, Object>();
        user.put("id", userId);
        user.put("name", name);
        user.put("color", color);
        var m = typed("hello");
        m.put("build", build);
        m.put("reload", reload);
        m.put("user", user);
        return message(m);
    }

    public TextMessage ack(String op, BatchResult r) {
        var m = typed("ack");
        m.put("op", op);
        m.put("batchId", r.batchId());
        m.put("rejected", r.rejected());
        m.put("createdIds", r.createdIds());
        return message(m);
    }

    /** {@code op} is set when the error answers a batch. */
    public TextMessage error(String op, String code, String message) {
        var m = typed("error");
        if (op != null) m.put("op", op);
        m.put("code", code);
        m.put("message", message);
        return message(m);
    }

    public TextMessage items(ListKey key, long by, UUID batchId, List<ItemDto> items, List<Long> deleted) {
        var m = list("items", key);
        m.put("by", by);
        m.put("batchId", batchId);
        m.put("items", items);
        m.put("deleted", deleted);
        return message(m);
    }

    public TextMessage reload(ListKey key) {
        return message(list("reload", key));
    }

    /** {@code ends}: the label of every end of the added links (and of the removed ones). */
    public TextMessage links(List<LinkView> added, List<Long> removed, List<ItemLabel> ends) {
        var m = typed("links");
        m.put("added", added);
        m.put("removed", removed);
        m.put("ends", ends);
        return message(m);
    }

    /** The whole presence of a list: the client replaces what it had. */
    public TextMessage presence(ListKey key, Collection<PresenceUser> users) {
        var m = list("presence", key);
        m.put("users", users);
        return message(m);
    }

    /**
     * What changed in a list's presence: the client adds or replaces the {@code joined} users, moves the {@code moved}
     * ones and drops the {@code left} ids. Empty parts are left out.
     */
    public TextMessage presenceChange(ListKey key, List<PresenceUser> joined, List<PresenceMove> moved, List<Long> left) {
        var m = list("presence", key);
        if (!joined.isEmpty()) m.put("joined", joined);
        if (!moved.isEmpty()) m.put("moved", moved);
        if (!left.isEmpty()) m.put("left", left);
        return message(m);
    }

    public TextMessage template(long projectId, ItemType type, int version) {
        var m = typed("template");
        m.put("project", projectId);
        m.put("type", type);
        m.put("version", version);
        return message(m);
    }

    /**
     * The open comment threads of one item, which replace what the client had: by field address, {@code _row} for row
     * threads, empty when none is open. Sent to the type's lists (a child's to its parent's child list too).
     */
    public TextMessage comments(long projectId, ItemType type, long itemId, Map<String, Integer> counts) {
        var m = typed("comments");
        m.put("project", projectId);
        m.put("type", type);
        m.put("item", itemId);
        m.put("counts", counts);
        return message(m);
    }

    /** The item's round or answers changed: a drawer showing it refetches its FlowView. Sent to the same lists as its comments. */
    public TextMessage flow(long projectId, ItemType type, long itemId) {
        var m = typed("flow");
        m.put("project", projectId);
        m.put("type", type);
        m.put("item", itemId);
        return message(m);
    }

    /**
     * The 현행 분석 marks of items of one list now ({@code {unreviewed, proposals}} by item id), which replace what the
     * client had for those ids; sent to the lists that hold the items.
     */
    public TextMessage analysis(long projectId, ItemType type, Map<Long, Object> marks) {
        var m = typed("analysis");
        m.put("project", projectId);
        m.put("type", type);
        m.put("marks", marks);
        return message(m);
    }

    /**
     * The open 영향확인 flags of items of one list now, by item id (0: none), which replace what the client had for those
     * ids; sent to the lists that hold the items, like their comments.
     */
    public TextMessage impact(long projectId, ItemType type, Map<Long, Integer> counts) {
        var m = typed("impact");
        m.put("project", projectId);
        m.put("type", type);
        m.put("counts", counts);
        return message(m);
    }

    /** One item's attachment count now, which replaces what the client had; sent to the same lists as its comments. */
    public TextMessage attachments(long projectId, ItemType type, long itemId, int count) {
        var m = typed("attachments");
        m.put("project", projectId);
        m.put("type", type);
        m.put("item", itemId);
        m.put("count", count);
        return message(m);
    }

    /** One user's unread notifications in the project now, and their newest note when one was just written (else null). */
    public TextMessage inbox(long projectId, int unread, NotificationView note) {
        var m = typed("inbox");
        m.put("project", projectId);
        m.put("unread", unread);
        if (note != null) m.put("note", note);
        return message(m);
    }

    /** A box someone is dragging in a diagram, where it is now; {@code end}: the drag ended there. */
    public TextMessage drag(long diagramId, long by, String name, String color, List<DiagramHub.DragNode> nodes, boolean end) {
        var m = typed("drag");
        m.put("diagram", diagramId);
        m.put("by", by);
        m.put("name", name);
        m.put("color", color);
        m.put("nodes", nodes);
        m.put("end", end);
        return message(m);
    }

    /** A diagram of the list's type made, renamed or deleted (req.diagram.DiagramListChangedEvent). */
    public TextMessage diagrams(ListKey key, Diagram diagram, boolean deleted) {
        var m = list("diagrams", key);
        m.put("diagram", diagram);
        if (deleted) m.put("deleted", true);
        return message(m);
    }

    /** Nodes of a diagram as stored now, a new name, or that the diagram was deleted. */
    public TextMessage diagram(DiagramChangedEvent e) {
        var m = typed("diagram");
        m.put("diagram", e.diagramId());
        m.put("by", e.by());
        m.put("nodes", e.nodes());
        if (e.name() != null) m.put("name", e.name());
        if (e.deleted()) m.put("deleted", true);
        return message(m);
    }

    public TextMessage pong() {
        return pong;
    }

    private static LinkedHashMap<String, Object> typed(String t) {
        var m = new LinkedHashMap<String, Object>();
        m.put("t", t);
        return m;
    }

    private static LinkedHashMap<String, Object> list(String t, ListKey key) {
        var m = typed(t);
        m.put("project", key.projectId());
        m.put("type", key.type());
        m.put("parent", key.parentId());
        return m;
    }

    /** Built from bytes so the payload length is never re-encoded per socket. */
    private TextMessage message(Map<String, Object> body) {
        return new TextMessage(json.writeValueAsBytes(body));
    }
}
