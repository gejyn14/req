package req.loadtest;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The documents' day as {@code web/src/doc/rehearsalDay.test.ts} made it with the web app's Yjs: each document's setup
 * content, and the history of the 40 hot documents and the 20 drawings (who sits where when, and every update in order),
 * with whole states at checkpoints and readable copies along the way. An update is known by its bytes, so a socket that
 * receives one knows which step of which document it is.
 */
final class DayPlan {

    /** The kinds of event that carry an update. */
    static final Set<String> CHANGES = Set.of("key", "chip", "join", "restore", "import", "move", "add");

    record Doc(long id, byte[] base, byte[] vector, String readable) {}

    record Checkpoint(int step, byte[] state, byte[] vector) {}

    /** {@code a}: the event as the plan wrote it ({@code [ms, kind, seat, ...]}); {@code step}: its index among the changes, else -1. */
    record Event(long atMs, String kind, int seat, JsonNode a, byte[] update, int step) {}

    /** One document's day. {@code index}: hot documents first, then the drawings. */
    record Timeline(int index, Doc doc, int seats, boolean drawing, List<Event> events, List<Checkpoint> checkpoints, TreeMap<Integer, String> readables,
            int steps) {

        Checkpoint checkpointAt(int step) {
            if (step == 0) return new Checkpoint(0, doc.base(), doc.vector());
            for (Checkpoint c : checkpoints) if (c.step() == step) return c;
            return null;
        }

        /** The readable copy of the latest point at or before {@code step} that has one. */
        String readableAt(int step) {
            var e = readables.floorEntry(step);
            return e == null ? doc.readable() : e.getValue();
        }
    }

    final int durationS;
    /** In the generator's order: the 300 화면 by index, then the 300 프로세스명세서. */
    final Map<Long, Doc> docs = new java.util.LinkedHashMap<>();
    final List<Timeline> timelines = new ArrayList<>();
    /** Every update by its bytes: {timeline index, step}. */
    final Map<ByteBuffer, int[]> updates = new HashMap<>();
    /** Every whole state by its bytes (setup content and checkpoints): {timeline index or -1, step}. */
    final Map<ByteBuffer, int[]> states = new HashMap<>();

    private DayPlan(int durationS) {
        this.durationS = durationS;
    }

    List<Timeline> hot() {
        return timelines.stream().filter(t -> !t.drawing()).toList();
    }

    List<Timeline> drawings() {
        return timelines.stream().filter(Timeline::drawing).toList();
    }

    static DayPlan read(Path file, JsonMapper json) {
        byte[] all;
        try {
            all = Files.readAllBytes(file);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        if (!new String(all, 0, 4, StandardCharsets.US_ASCII).equals("RDY1")) throw new IllegalArgumentException(file + " is not a plan of rehearsalDay.test.ts");
        int jsonLength = ByteBuffer.wrap(all, 4, 4).getInt();
        JsonNode h = json.readTree(new String(all, 8, jsonLength, StandardCharsets.UTF_8));
        int blob = 8 + jsonLength;
        DayPlan p = new DayPlan(h.get("durationS").asInt());
        for (JsonNode d : h.get("docs")) {
            Doc doc = new Doc(d.get("id").asLong(), slice(all, blob, d.get("base")), slice(all, blob, d.get("vector")), d.get("readable").asString());
            p.docs.put(doc.id(), doc);
        }
        for (JsonNode t : h.get("hot")) p.timeline(all, blob, t, false);
        for (JsonNode t : h.get("drawings")) p.timeline(all, blob, t, true);
        for (Doc d : p.docs.values()) p.states.putIfAbsent(ByteBuffer.wrap(d.base()), new int[] {-1, 0});
        for (Timeline t : p.timelines) {
            p.states.put(ByteBuffer.wrap(t.doc().base()), new int[] {t.index(), 0});
            for (Checkpoint c : t.checkpoints()) p.states.put(ByteBuffer.wrap(c.state()), new int[] {t.index(), c.step()});
        }
        return p;
    }

    private void timeline(byte[] all, int blob, JsonNode t, boolean drawing) {
        int index = timelines.size();
        List<Event> events = new ArrayList<>();
        int step = 0;
        for (JsonNode a : t.get("events")) {
            String kind = a.get(1).asString();
            byte[] update = null;
            int s = -1;
            if (CHANGES.contains(kind)) {
                update = Arrays.copyOfRange(all, blob + a.get(3).asInt(), blob + a.get(3).asInt() + a.get(4).asInt());
                s = step++;
                updates.put(ByteBuffer.wrap(update), new int[] {index, s});
            }
            events.add(new Event(a.get(0).asLong(), kind, a.get(2).asInt(), a, update, s));
        }
        List<Checkpoint> cps = new ArrayList<>();
        for (JsonNode c : t.get("checkpoints")) cps.add(new Checkpoint(c.get("step").asInt(), slice(all, blob, c.get("state")), slice(all, blob, c.get("vector"))));
        TreeMap<Integer, String> readables = new TreeMap<>();
        for (JsonNode r : t.path("readables")) readables.put(r.get(0).asInt(), r.get(1).asString());
        long id = t.get("id").asLong();
        timelines.add(new Timeline(index, docs.get(id), drawing ? 2 : t.get("seats").asInt(), drawing, events, cps, readables, step));
    }

    private static byte[] slice(byte[] all, int blob, JsonNode span) {
        int off = blob + span.get(0).asInt();
        return Arrays.copyOfRange(all, off, off + span.get(1).asInt());
    }
}
