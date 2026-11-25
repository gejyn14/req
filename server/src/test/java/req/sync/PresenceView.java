package req.sync;

import java.util.Map;
import java.util.TreeMap;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.JsonNodeFactory;
import tools.jackson.databind.node.ObjectNode;

/** The users one client shows after the presence messages it got, as web/src/sync/presence.ts applies them. */
final class PresenceView {

    private final Map<Long, ObjectNode> users = new TreeMap<>();

    /** A whole list replaces what was shown; a change adds the joined, moves the moved and drops the left. */
    void apply(JsonNode m) {
        if (m.has("users")) {
            users.clear();
            for (JsonNode u : m.path("users")) users.put(u.path("id").asLong(), (ObjectNode) u.deepCopy());
            return;
        }
        for (JsonNode id : m.path("left")) users.remove(id.asLong());
        for (JsonNode u : m.path("joined")) users.put(u.path("id").asLong(), (ObjectNode) u.deepCopy());
        for (JsonNode mv : m.path("moved")) {
            ObjectNode u = users.get(mv.path("id").asLong());
            if (u == null) continue;
            u.set("item", mv.path("item"));
            u.set("field", mv.path("field"));
        }
    }

    /** By id, as the server orders a whole list. */
    ArrayNode users() {
        ArrayNode out = JsonNodeFactory.instance.arrayNode();
        users.values().forEach(out::add);
        return out;
    }
}
