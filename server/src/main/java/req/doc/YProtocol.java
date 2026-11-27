package req.doc;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * The messages of a document socket. 0 to 3 are y-websocket's, byte for byte as y-protocols writes them: sync (step 1:
 * a state vector; step 2 and update: a Yjs update), awareness, auth (permission denied) and query awareness. 100 and up
 * are this server's: what y-websocket leaves to the server (an acknowledged append, compaction, the readable copy, who
 * put in an @chip).
 *
 * <p>A frame from the server may hold several messages one after another (the stored state a joining client gets); a
 * client sends one message per frame.
 */
public final class YProtocol {

    static final int SYNC = 0;
    static final int AWARENESS = 1;
    static final int AUTH = 2;
    static final int QUERY_AWARENESS = 3;
    static final int SYNCED = 100;
    static final int ACK = 101;
    static final int COMPACT_REQUEST = 102;
    static final int COMPACT = 103;
    static final int COMPACTED = 104;
    static final int READABLE_REQUEST = 105;
    static final int READABLE = 106;
    static final int MENTIONS = 107;
    static final int MAX_MENTIONS = 1000;
    private static final int STEP1 = 0;
    private static final int STEP2 = 1;
    private static final int UPDATE = 2;
    private static final int PERMISSION_DENIED = 0;

    private YProtocol() {}

    public sealed interface Message permits SyncStep1, SyncStep2, Update, Awareness, QueryAwareness, PermissionDenied, Synced, Ack,
            CompactRequest, Compact, Compacted, ReadableRequest, Readable, Mentions {}

    /** Either side's state vector; the server answers a client's with the stored state. */
    public record SyncStep1(byte[] stateVector) implements Message {
        @Override
        public boolean equals(Object o) {
            return o instanceof SyncStep1 s && Arrays.equals(stateVector, s.stateVector);
        }

        @Override
        public int hashCode() {
            return Arrays.hashCode(stateVector);
        }
    }

    /** What the other side lacks, as one Yjs update. */
    public record SyncStep2(byte[] update) implements Message {
        @Override
        public boolean equals(Object o) {
            return o instanceof SyncStep2 s && Arrays.equals(update, s.update);
        }

        @Override
        public int hashCode() {
            return Arrays.hashCode(update);
        }
    }

    /** A change, as Yjs's update event gives it. */
    public record Update(byte[] update) implements Message {
        @Override
        public boolean equals(Object o) {
            return o instanceof Update s && Arrays.equals(update, s.update);
        }

        @Override
        public int hashCode() {
            return Arrays.hashCode(update);
        }
    }

    /** One client's awareness state: its JSON, or "null" once it left. */
    public record AwarenessEntry(long client, long clock, String state) {}

    public record Awareness(List<AwarenessEntry> entries) implements Message {}

    public record QueryAwareness() implements Message {}

    /** y-protocols auth: the server refused a change; the client may only read. */
    public record PermissionDenied(String reason) implements Message {}

    /** After the stored state: the last stored update's number and whether this socket may change the document. */
    public record Synced(long head, boolean canWrite) implements Message {}

    /** The client's oldest unanswered change is stored as update {@code seq}. */
    public record Ack(long seq) implements Message {}

    /** Asks the client for the whole state, which must hold every stored update up to {@code seq}. */
    public record CompactRequest(long seq) implements Message {}

    /** The whole state (Y.encodeStateAsUpdate) and its state vector, said to hold every update up to {@code seq}. */
    public record Compact(long seq, byte[] snapshot, byte[] stateVector) implements Message {
        @Override
        public boolean equals(Object o) {
            return o instanceof Compact c && seq == c.seq && Arrays.equals(snapshot, c.snapshot) && Arrays.equals(stateVector, c.stateVector);
        }

        @Override
        public int hashCode() {
            return Objects.hash(seq, Arrays.hashCode(snapshot), Arrays.hashCode(stateVector));
        }
    }

    public record Compacted(long seq, boolean kept) implements Message {}

    /** Asks the client for the readable copy of a document that holds every update up to {@code seq}. */
    public record ReadableRequest(long seq) implements Message {}

    /** The readable copy ({"doc": ProseMirror JSON}) of a document that holds every update up to {@code seq}. */
    public record Readable(long seq, String json) implements Message {}

    /** The people whose @chips the client's next update puts in: it, not whoever sends the readable copy, named them. */
    public record Mentions(List<Long> users) implements Message {}

    /** Exactly one message. */
    public static Message read(byte[] frame) {
        List<Message> all = readAll(frame);
        if (all.size() != 1) throw new YFormatException(all.isEmpty() ? "empty frame" : "more than one message");
        return all.getFirst();
    }

    public static List<Message> readAll(byte[] frame) {
        YReader r = new YReader(frame);
        List<Message> out = new ArrayList<>();
        while (r.hasMore()) out.add(next(r));
        return out;
    }

    private static Message next(YReader r) {
        long type = r.varUint();
        return switch ((int) Math.min(type, Integer.MAX_VALUE)) {
            case SYNC -> {
                long step = r.varUint();
                if (step == STEP1) yield new SyncStep1(r.varBytes());
                if (step == STEP2) yield new SyncStep2(r.varBytes());
                if (step == UPDATE) yield new Update(r.varBytes());
                throw new YFormatException("unknown sync step " + step);
            }
            case AWARENESS -> new Awareness(awarenessEntries(r.varBytes()));
            case AUTH -> {
                if (r.varUint() != PERMISSION_DENIED) throw new YFormatException("unknown auth message");
                yield new PermissionDenied(r.varString());
            }
            case QUERY_AWARENESS -> new QueryAwareness();
            case SYNCED -> new Synced(r.varUint(), (r.varUint() & 1) == 1);
            case ACK -> new Ack(r.varUint());
            case COMPACT_REQUEST -> new CompactRequest(r.varUint());
            case COMPACT -> new Compact(r.varUint(), r.varBytes(), r.varBytes());
            case COMPACTED -> new Compacted(r.varUint(), r.varUint() == 1);
            case READABLE_REQUEST -> new ReadableRequest(r.varUint());
            case READABLE -> new Readable(r.varUint(), r.varString());
            case MENTIONS -> new Mentions(users(r));
            default -> throw new YFormatException("unknown message " + type);
        };
    }

    private static List<AwarenessEntry> awarenessEntries(byte[] payload) {
        YReader r = new YReader(payload);
        int n = r.count();
        List<AwarenessEntry> out = new ArrayList<>(n);
        for (int i = 0; i < n; i++) out.add(new AwarenessEntry(r.varUint(), r.varUint(), r.varString()));
        if (r.hasMore()) throw new YFormatException("bytes after the awareness update");
        return out;
    }

    private static List<Long> users(YReader r) {
        int n = r.count();
        if (n > MAX_MENTIONS) throw new YFormatException("more than " + MAX_MENTIONS + " people");
        List<Long> out = new ArrayList<>(n);
        for (int i = 0; i < n; i++) {
            long id = r.varUint();
            if (id < 1) throw new YFormatException("a user id below 1");
            out.add(id);
        }
        return out;
    }

    /** An encoded state vector (Y.encodeStateVector). */
    public static Map<Long, Long> stateVector(byte[] encoded) {
        YReader r = new YReader(encoded);
        int n = r.count();
        Map<Long, Long> sv = new HashMap<>();
        for (int i = 0; i < n; i++) sv.put(r.varUint(), r.varUint());
        if (r.hasMore()) throw new YFormatException("bytes after the state vector");
        return sv;
    }

    // ---- writing

    public static byte[] syncStep1(Map<Long, Long> sv) {
        Writer sub = new Writer();
        sub.varUint(sv.size());
        sv.entrySet().stream().sorted(Map.Entry.<Long, Long>comparingByKey(Comparator.reverseOrder())).forEach(e -> {
            sub.varUint(e.getKey());
            sub.varUint(e.getValue());
        });
        return new Writer().varUint(SYNC).varUint(STEP1).varBytes(sub.bytes()).bytes();
    }

    public static byte[] syncStep2(byte[] update) {
        return new Writer().varUint(SYNC).varUint(STEP2).varBytes(update).bytes();
    }

    public static byte[] update(byte[] update) {
        return new Writer().varUint(SYNC).varUint(UPDATE).varBytes(update).bytes();
    }

    public static byte[] awareness(List<AwarenessEntry> entries) {
        Writer sub = new Writer().varUint(entries.size());
        for (AwarenessEntry e : entries) sub.varUint(e.client()).varUint(e.clock()).varString(e.state());
        return new Writer().varUint(AWARENESS).varBytes(sub.bytes()).bytes();
    }

    public static byte[] permissionDenied(String reason) {
        return new Writer().varUint(AUTH).varUint(PERMISSION_DENIED).varString(reason).bytes();
    }

    public static byte[] synced(long head, boolean canWrite) {
        return new Writer().varUint(SYNCED).varUint(head).varUint(canWrite ? 1 : 0).bytes();
    }

    public static byte[] ack(long seq) {
        return new Writer().varUint(ACK).varUint(seq).bytes();
    }

    public static byte[] compactRequest(long seq) {
        return new Writer().varUint(COMPACT_REQUEST).varUint(seq).bytes();
    }

    public static byte[] compact(Compact c) {
        return new Writer().varUint(COMPACT).varUint(c.seq()).varBytes(c.snapshot()).varBytes(c.stateVector()).bytes();
    }

    public static byte[] compacted(long seq, boolean kept) {
        return new Writer().varUint(COMPACTED).varUint(seq).varUint(kept ? 1 : 0).bytes();
    }

    public static byte[] readableRequest(long seq) {
        return new Writer().varUint(READABLE_REQUEST).varUint(seq).bytes();
    }

    public static byte[] readable(Readable r) {
        return new Writer().varUint(READABLE).varUint(r.seq()).varString(r.json()).bytes();
    }

    public static byte[] mentions(List<Long> users) {
        Writer w = new Writer().varUint(MENTIONS).varUint(users.size());
        for (long id : users) w.varUint(id);
        return w.bytes();
    }

    public static byte[] queryAwareness() {
        return new Writer().varUint(QUERY_AWARENESS).bytes();
    }

    /** Yjs updates to apply in order, outside a socket (a document a 기준선 kept): their count, then each as a varUint8Array. */
    public static byte[] updates(List<byte[]> updates) {
        Writer w = new Writer().varUint(updates.size());
        for (byte[] u : updates) w.varBytes(u);
        return w.bytes();
    }

    /** The messages packed into frames of at most {@code maxFrameBytes}, in order; a longer message goes alone. */
    public static List<byte[]> frames(List<byte[]> messages, int maxFrameBytes) {
        List<byte[]> out = new ArrayList<>();
        Writer frame = new Writer();
        for (byte[] m : messages) {
            if (frame.size() > 0 && frame.size() + m.length > maxFrameBytes) {
                out.add(frame.bytes());
                frame = new Writer();
            }
            frame.raw(m);
        }
        if (frame.size() > 0) out.add(frame.bytes());
        return out;
    }

    /** lib0's encoding: varUint, varUint8Array and varString as it writes them. */
    static final class Writer {
        private byte[] buf = new byte[32];
        private int size;

        Writer varUint(long n) {
            while (n > 0x7f) {
                put((int) (0x80 | (n & 0x7f)));
                n >>>= 7;
            }
            put((int) n);
            return this;
        }

        Writer varBytes(byte[] b) {
            varUint(b.length);
            return raw(b);
        }

        Writer varString(String s) {
            return varBytes(s.getBytes(StandardCharsets.UTF_8));
        }

        Writer raw(byte[] b) {
            ensure(b.length);
            System.arraycopy(b, 0, buf, size, b.length);
            size += b.length;
            return this;
        }

        int size() {
            return size;
        }

        byte[] bytes() {
            return Arrays.copyOf(buf, size);
        }

        private void put(int b) {
            ensure(1);
            buf[size++] = (byte) b;
        }

        private void ensure(int n) {
            if (size + n > buf.length) buf = Arrays.copyOf(buf, Math.max(buf.length * 2, size + n));
        }
    }
}
