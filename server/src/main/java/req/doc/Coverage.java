package req.doc;

import java.util.HashMap;
import java.util.Map;

/**
 * What Yjs content holds, read from its bytes: per client, the clocks of its structs (skips left out) and the clocks it
 * deletes. Content A covers content B when A has every struct and every delete of B, which is what a compacted state
 * must do for the updates it replaces. Not thread-safe.
 */
public final class Coverage {

    private final Map<Long, Ranges> structs = new HashMap<>();
    private final Map<Long, Ranges> deletes = new HashMap<>();

    public Map<Long, Ranges> structs() {
        return structs;
    }

    public Map<Long, Ranges> deletes() {
        return deletes;
    }

    void addStruct(long client, long start, long end) {
        structs.computeIfAbsent(client, c -> new Ranges()).add(start, end);
    }

    void addDelete(long client, long start, long end) {
        deletes.computeIfAbsent(client, c -> new Ranges()).add(start, end);
    }

    /** Per client, how far its structs run without a gap from clock 0 (clients with none left out), as Yjs counts it. */
    public Map<Long, Long> stateVector() {
        Map<Long, Long> sv = new HashMap<>();
        structs.forEach((client, r) -> {
            long clock = r.runFromZero();
            if (clock > 0) sv.put(client, clock);
        });
        return sv;
    }

    public boolean covers(Coverage other) {
        return within(other.structs, structs) && within(other.deletes, deletes);
    }

    public void add(Coverage other) {
        other.structs.forEach((client, r) -> structs.computeIfAbsent(client, c -> new Ranges()).addAll(r));
        other.deletes.forEach((client, r) -> deletes.computeIfAbsent(client, c -> new Ranges()).addAll(r));
    }

    private static boolean within(Map<Long, Ranges> part, Map<Long, Ranges> whole) {
        for (Map.Entry<Long, Ranges> e : part.entrySet()) {
            if (e.getValue().isEmpty()) continue;
            Ranges w = whole.get(e.getKey());
            if (w == null || !w.contains(e.getValue())) return false;
        }
        return true;
    }
}
