package req.doc;

import jakarta.annotation.PreDestroy;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.util.unit.DataSize;
import org.springframework.web.socket.BinaryMessage;
import org.springframework.web.socket.CloseStatus;
import req.auth.UserPrincipal;
import req.doc.DocRepository.Facts;
import req.doc.DocRepository.Stored;
import req.doc.DocRoom.Copy;
import req.doc.DocRoom.Grant;
import req.doc.DocRoom.Member;
import req.doc.DocRoom.Presence;
import req.doc.YProtocol.AwarenessEntry;
import req.item.ItemDto;
import req.item.ItemsChangedEvent;
import req.sync.Outbound;
import req.sync.PresenceTracker;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The open documents. A socket that joins is sent the stored state (the latest snapshot, then every update after it),
 * the server's state vector, who else is there, and SYNCED. An update from a writer gets the next number, is stored,
 * and only then goes to the others; its sender gets ACK with the number. A reader's update is refused with y-protocols'
 * permission denied.
 *
 * <p>The server never merges Yjs data. When the updates since the latest snapshot pass a size or a count, or the
 * document has been still for a while, one writer is asked for its whole state (COMPACT_REQUEST); it is kept as the
 * next snapshot if it holds everything it would replace ({@link DocService#compact}). A few seconds after the last
 * update, one writer is asked for the readable copy (READABLE_REQUEST); should it leave before answering, the next
 * writer is asked at once. Writers send it too when they stop typing; a document stores one a readable-gap at most.
 */
@Component
public class DocRooms {

    private static final Logger log = LoggerFactory.getLogger(DocRooms.class);
    private static final JsonMapper JSON = JsonMapper.shared();
    static final CloseStatus GONE = new CloseStatus(4404, "no document");
    static final CloseStatus TOO_FAST = new CloseStatus(4429, "too many messages");
    static final String READ_ONLY = "이 문서는 읽기만 할 수 있습니다.";
    /** Yjs client ids one socket may speak for in awareness: a page makes one, a reload of the editor another. */
    private static final int CLIENTS_PER_SOCKET = 4;
    private final DocService docs;
    private final Clock clock;
    private final ConcurrentHashMap<Long, DocRoom> rooms = new ConcurrentHashMap<>();
    private final int frameBytes;
    private final double socketRate;
    private final int socketBurst;
    private final double docRate;
    private final int docBurst;
    private final long readableIdleNanos;
    private final long readableBusyNanos;
    private final long readableGapNanos;
    private final long compactBytes;
    private final int compactCount;
    private final long compactIdleNanos;
    private final long grantTimeoutNanos;
    private final long retryNanos;
    private final long lingerNanos;
    private final int maxAwarenessChars;
    private final ScheduledExecutorService sweeper = Executors.newSingleThreadScheduledExecutor(Thread.ofVirtual().name("doc-sweep").factory());

    public DocRooms(DocService docs, Clock clock,
            @Value("${req.doc.frame-size:256KB}") DataSize frameSize,
            @Value("${req.doc.socket-rate:100}") double socketRate,
            @Value("${req.doc.socket-burst:500}") int socketBurst,
            @Value("${req.doc.doc-rate:1000}") double docRate,
            @Value("${req.doc.doc-burst:2000}") int docBurst,
            @Value("${req.doc.readable-idle:3s}") Duration readableIdle,
            @Value("${req.doc.readable-busy:30s}") Duration readableBusy,
            @Value("${req.doc.readable-gap:1s}") Duration readableGap,
            @Value("${req.doc.compact-size:1MB}") DataSize compactSize,
            @Value("${req.doc.compact-count:10000}") int compactCount,
            @Value("${req.doc.compact-idle:60s}") Duration compactIdle,
            @Value("${req.doc.grant-timeout:30s}") Duration grantTimeout,
            @Value("${req.doc.compact-retry:60s}") Duration retry,
            @Value("${req.doc.linger:30s}") Duration linger,
            @Value("${req.doc.max-awareness-size:4KB}") DataSize maxAwareness) {
        this.docs = docs;
        this.clock = clock;
        this.frameBytes = (int) frameSize.toBytes();
        this.socketRate = socketRate;
        this.socketBurst = socketBurst;
        this.docRate = docRate;
        this.docBurst = docBurst;
        this.readableIdleNanos = readableIdle.toNanos();
        this.readableBusyNanos = readableBusy.toNanos();
        this.readableGapNanos = readableGap.toNanos();
        this.compactBytes = compactSize.toBytes();
        this.compactCount = compactCount;
        this.compactIdleNanos = compactIdle.toNanos();
        this.grantTimeoutNanos = grantTimeout.toNanos();
        this.retryNanos = retry.toNanos();
        this.lingerNanos = linger.toNanos();
        this.maxAwarenessChars = (int) maxAwareness.toBytes();
        sweeper.scheduleWithFixedDelay(this::sweep, 250, 250, TimeUnit.MILLISECONDS);
    }

    private static BinaryMessage binary(byte[] b) {
        return new BinaryMessage(b);
    }

    // ---- joining and leaving

    /** Registers the socket in the document's room and sends it the stored state. Null when the socket closed meanwhile. */
    Member join(Outbound out, UserPrincipal u, Facts facts) {
        DocRoom room;
        Member m;
        Stored first = null;
        Map<Long, Long> sv;
        List<AwarenessEntry> present;
        while (true) {
            room = rooms.computeIfAbsent(facts.itemId(), id -> new DocRoom(id, facts, new Rate(docRate, docBurst)));
            room.lock.lock();
            try {
                if (room.closed) continue;
                if (!room.loaded) first = load(room);
                m = new Member(room, out, u.id(), u.displayName(), PresenceTracker.color(u.id()), new Rate(socketRate, socketBurst));
                m.writer = docs.canWrite(u, room.facts);
                room.members.put(out.id(), m);
                if (out.isClosed()) { // its leave ran before it was here
                    room.members.remove(out.id());
                    return null;
                }
                sv = room.coverage.stateVector();
                present = presence(room);
                break;
            } finally {
                room.lock.unlock();
            }
        }
        // Read after registering: an update stored meanwhile is both read and relayed, which Yjs takes twice alike.
        Stored stored = first != null ? first : docs.stored(room.itemId);
        List<byte[]> messages = new ArrayList<>(stored.updates().size() + 1);
        if (stored.snapshot() != null) messages.add(YProtocol.syncStep2(stored.snapshot().data()));
        for (byte[] update : stored.updates()) messages.add(YProtocol.update(update));
        for (byte[] frame : YProtocol.frames(messages, frameBytes)) out.send(binary(frame));
        out.send(binary(YProtocol.syncStep1(sv)));
        if (!present.isEmpty()) out.send(binary(YProtocol.awareness(present)));
        out.send(binary(YProtocol.synced(stored.head(), m.writer)));
        m.live = true;
        return m;
    }

    private Stored load(DocRoom room) {
        Stored s = docs.stored(room.itemId);
        Coverage c = new Coverage();
        if (s.snapshot() != null) c.add(YUpdate.read(s.snapshot().data()));
        long bytes = 0;
        for (byte[] update : s.updates()) {
            c.add(YUpdate.read(update));
            bytes += update.length;
        }
        long now = System.nanoTime();
        room.coverage = c;
        room.head = s.head();
        room.sinceBytes = bytes;
        room.sinceCount = s.updates().size();
        long ago = s.lastAt() == null ? Long.MAX_VALUE / 4 : Math.max(0, Duration.between(s.lastAt(), clock.instant()).toNanos());
        room.lastAppendNanos = now - Math.min(ago, Long.MAX_VALUE / 4);
        DocRepository.ReadableState copy = docs.readableState(room.itemId);
        room.readableStored = copy.seq();
        // a copy kept before documents had markdown or the drawing is asked for again, so the export and 기준선 비교 have it
        room.readableAsked = copy.outdated() && room.head > 0 ? Math.min(copy.seq(), room.head - 1) : copy.seq();
        room.unaskedSinceNanos = room.lastAppendNanos;
        room.loaded = true;
        return s;
    }

    void leave(Outbound out, long itemId) {
        DocRoom room = rooms.get(itemId);
        if (room == null) return;
        room.lock.lock();
        try {
            Member m = room.members.remove(out.id());
            if (m == null) return;
            if (room.grant != null && room.grant.member() == m) room.grant = null;
            if (room.lastAppender == m) room.lastAppender = null;
            if (room.readableFrom == m) {
                room.readableFrom = null;
                if (room.readableStored < room.readableAsked) askReadable(room);
            }
            List<AwarenessEntry> gone = new ArrayList<>();
            for (long client : m.clients) {
                Presence p = room.awareness.get(client);
                if (p == null || p.owner() != m) continue;
                room.awareness.remove(client);
                gone.add(new AwarenessEntry(client, p.clock() + 1, "null"));
            }
            if (!gone.isEmpty()) relay(room, null, YProtocol.awareness(gone));
            if (room.members.isEmpty()) room.emptySinceNanos = System.nanoTime();
        } finally {
            room.lock.unlock();
        }
    }

    // ---- what a member sends

    /** A change, from {@code update} or the answer to the server's sync step 1. */
    void write(Member m, UserPrincipal u, byte[] update) {
        DocRoom room = m.room;
        Coverage cov = YUpdate.read(update);
        if (!docs.canWrite(u, room.facts)) {
            m.writer = false;
            m.out.send(binary(YProtocol.permissionDenied(READ_ONLY)));
            return;
        }
        m.writer = true;
        long wait = room.appends.reserve(System.nanoTime());
        if (wait > 0) sleep(wait);
        room.lock.lock();
        try {
            if (room.closed) return;
            if (room.coverage.covers(cov)) { // nothing new: the answer to a sync step 1 after a quiet reconnect
                settleClaim(room, m);
                m.out.send(binary(YProtocol.ack(room.head)));
                return;
            }
            long seq = room.head + 1;
            docs.append(room.itemId, seq, update, u.id(), clock.instant());
            long now = System.nanoTime();
            if (room.head <= room.readableAsked) room.unaskedSinceNanos = now;
            room.head = seq;
            settleClaim(room, m);
            room.coverage.add(cov);
            room.sinceBytes += update.length;
            room.sinceCount++;
            room.lastAppendNanos = now;
            room.lastAppender = m;
            relay(room, m, YProtocol.update(update));
            m.out.send(binary(YProtocol.ack(seq)));
            if (room.grant == null && now >= room.nextGrantNanos && (room.sinceBytes >= compactBytes || room.sinceCount >= compactCount)) {
                grant(room, m, now);
            }
        } finally {
            room.lock.unlock();
        }
    }

    /**
     * Stores an update the server made (a 현행 분석 import), through the room so its order is the order every member gets:
     * {@code make} gets the stored state's structs (client to clock ranges) and a client id none of them has, and gives
     * the update. Opens the room for the write when none is open, and closes it again when nobody is in it. The readable
     * copy of the update is the caller's to store, so no member is asked for one. Returns the update's seq.
     */
    long writeServer(Facts facts, long userId, java.util.function.BiFunction<Map<Long, Ranges>, Long, byte[]> make) {
        while (true) {
            DocRoom room = rooms.computeIfAbsent(facts.itemId(), id -> new DocRoom(id, facts, new Rate(docRate, docBurst)));
            room.lock.lock();
            try {
                if (room.closed) continue;
                if (!room.loaded) load(room);
                long client;
                do {
                    client = java.util.concurrent.ThreadLocalRandom.current().nextLong(1, 1L << 32);
                } while (room.coverage.structs().containsKey(client) || room.coverage.deletes().containsKey(client));
                byte[] update = make.apply(room.coverage.structs(), client);
                Coverage cov = YUpdate.read(update);
                long seq = room.head + 1;
                docs.append(room.itemId, seq, update, userId, clock.instant());
                long now = System.nanoTime();
                room.head = seq;
                room.coverage.add(cov);
                room.sinceBytes += update.length;
                room.sinceCount++;
                room.lastAppendNanos = now;
                room.readableAsked = seq;
                room.readableStored = seq;
                room.unaskedSinceNanos = now;
                relay(room, null, YProtocol.update(update));
                if (room.members.isEmpty()) {
                    room.closed = true;
                    rooms.remove(room.itemId, room);
                }
                return seq;
            } finally {
                room.lock.unlock();
            }
        }
    }

    private static void sleep(long nanos) {
        try {
            Thread.sleep(Duration.ofNanos(nanos));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /** Relays the member's own awareness entries, each stamped with the member's name and colour. */
    void awareness(Member m, List<AwarenessEntry> entries) {
        List<AwarenessEntry> stamped = new ArrayList<>(entries.size());
        for (AwarenessEntry e : entries) {
            String state = stamp(m, e.state());
            if (state != null) stamped.add(new AwarenessEntry(e.client(), e.clock(), state));
        }
        DocRoom room = m.room;
        room.lock.lock();
        try {
            List<AwarenessEntry> out = new ArrayList<>(stamped.size());
            for (AwarenessEntry e : stamped) {
                Presence p = room.awareness.get(e.client());
                if (p != null && p.owner() != m) continue; // another socket's client
                if (!m.clients.contains(e.client())) {
                    if (m.clients.size() >= CLIENTS_PER_SOCKET) continue;
                    m.clients.add(e.client());
                }
                if ("null".equals(e.state())) room.awareness.remove(e.client());
                else room.awareness.put(e.client(), new Presence(m, e.clock(), e.state()));
                out.add(e);
            }
            if (!out.isEmpty()) relay(room, m, YProtocol.awareness(out));
        } finally {
            room.lock.unlock();
        }
    }

    /** The state with {@code user} set to the member's name and colour; null when it is not a JSON object or too long. */
    private String stamp(Member m, String state) {
        if ("null".equals(state)) return state;
        if (state.length() > maxAwarenessChars) return null;
        JsonNode n;
        try {
            n = JSON.readTree(state);
        } catch (RuntimeException e) {
            return null;
        }
        if (!(n instanceof ObjectNode o)) return null;
        o.putObject("user").put("name", m.name).put("color", m.color).put("id", m.userId);
        return JSON.writeValueAsString(o);
    }

    void queryAwareness(Member m) {
        List<AwarenessEntry> present;
        m.room.lock.lock();
        try {
            present = presence(m.room);
        } finally {
            m.room.lock.unlock();
        }
        if (!present.isEmpty()) m.out.send(binary(YProtocol.awareness(present)));
    }

    void compact(Member m, UserPrincipal u, YProtocol.Compact k) {
        DocRoom room = m.room;
        Grant g;
        room.lock.lock();
        try {
            g = room.grant;
        } finally {
            room.lock.unlock();
        }
        if (g == null || g.member() != m || g.seq() != k.seq()) {
            m.out.send(binary(YProtocol.compacted(k.seq(), false)));
            return;
        }
        boolean kept = docs.canWrite(u, room.facts) && docs.compact(room.itemId, k.seq(), k.snapshot(), k.stateVector(), u.id(), clock.instant());
        room.lock.lock();
        try {
            if (room.grant == g) room.grant = null;
            if (kept) {
                room.sinceBytes -= g.bytes();
                room.sinceCount -= g.count();
            } else {
                room.nextGrantNanos = System.nanoTime() + retryNanos;
            }
        } finally {
            room.lock.unlock();
        }
        m.out.send(binary(YProtocol.compacted(k.seq(), kept)));
    }

    /** The member's next stored update puts in @chips of these people: whoever sends the readable copy, they named them. */
    void mentions(Member m, UserPrincipal u, List<Long> users) {
        if (!docs.canWrite(u, m.room.facts)) return;
        m.room.lock.lock();
        try {
            for (long id : users) if (m.claim.size() < YProtocol.MAX_MENTIONS) m.claim.add(id);
        } finally {
            m.room.lock.unlock();
        }
    }

    /**
     * A writer's readable copy. One document stores one a readable-gap at most (each is an 이력 row and a 내용 변경):
     * one that comes sooner waits, a newer one taking its place, and the sweep stores it once the gap has passed.
     */
    void readable(Member m, UserPrincipal u, YProtocol.Readable r) {
        DocRoom room = m.room;
        if (!docs.canWrite(u, room.facts)) return;
        Copy due;
        room.lock.lock();
        try {
            if (r.seq() > room.head) return; // it cannot hold an update not stored yet
            if (room.waitingCopy != null && room.waitingCopy.readable().seq() > r.seq()) return;
            room.waitingCopy = new Copy(u.id(), r);
            room.readableAsked = Math.max(room.readableAsked, r.seq());
            due = dueCopy(room, System.nanoTime());
        } finally {
            room.lock.unlock();
        }
        if (due != null) store(room, due);
    }

    /** Under the room's lock: the waiting copy, taken, when none is being stored and the gap since the last has passed. */
    private static Copy dueCopy(DocRoom room, long now) {
        Copy c = room.waitingCopy;
        if (c == null || room.storingCopy || now < room.copyDueNanos) return null;
        room.waitingCopy = null;
        room.storingCopy = true;
        return c;
    }

    /** Stores a copy taken by {@link #dueCopy}; the mentions it credits are the stored claims up to its seq (doc_claim). */
    private void store(DocRoom room, Copy copy) {
        YProtocol.Readable r = copy.readable();
        try {
            docs.saveReadable(room.itemId, room.facts.projectId(), r.seq(), r.json(), copy.userId(), clock.instant());
            room.lock.lock();
            try {
                room.readableStored = Math.max(room.readableStored, r.seq());
            } finally {
                room.lock.unlock();
            }
        } finally {
            room.lock.lock();
            try {
                room.storingCopy = false;
                room.copyDueNanos = System.nanoTime() + readableGapNanos;
            } finally {
                room.lock.unlock();
            }
        }
    }

    // ---- under the room's lock

    /**
     * The member's pending claim belongs to the room's latest update, which holds what it names. Stored (doc_claim), so a
     * restart or a room forgotten while empty does not hand the mention to whoever sends the next copy.
     */
    private void settleClaim(DocRoom room, Member m) {
        if (m.claim.isEmpty()) return;
        docs.claim(room.itemId, room.head, m.userId, Set.copyOf(m.claim));
        m.claim.clear();
    }

    private static void relay(DocRoom room, Member except, byte[] message) {
        for (Member o : room.members.values()) if (o != except) o.out.send(binary(message));
    }

    private static List<AwarenessEntry> presence(DocRoom room) {
        List<AwarenessEntry> out = new ArrayList<>(room.awareness.size());
        room.awareness.forEach((client, p) -> out.add(new AwarenessEntry(client, p.clock(), p.state())));
        return out;
    }

    private static void grant(DocRoom room, Member m, long now) {
        room.grant = new Grant(m, room.head, room.sinceBytes, room.sinceCount, now);
        m.out.send(binary(YProtocol.compactRequest(room.head)));
    }

    /**
     * Asks a writer for the readable copy of everything stored. With none in the room, the stored copy is what is asked
     * for, so the sweep asks the next writer who joins.
     */
    private static void askReadable(DocRoom room) {
        Member w = writer(room);
        room.readableFrom = w;
        if (w == null) {
            room.readableAsked = room.readableStored;
            return;
        }
        w.out.send(binary(YProtocol.readableRequest(room.head)));
        room.readableAsked = room.head;
    }

    /** The member to ask for a whole state or the readable copy: whoever wrote last, else any writer that has the stored state. */
    private static Member writer(DocRoom room) {
        Member last = room.lastAppender;
        if (last != null && last.live && last.writer) return last;
        for (Member o : room.members.values()) if (o.live && o.writer) return o;
        return null;
    }

    // ---- in the background

    private void sweep() {
        try {
            long now = System.nanoTime();
            for (DocRoom room : rooms.values()) {
                List<Member> stalled = new ArrayList<>();
                Copy due = null;
                room.lock.lock();
                try {
                    if (room.closed || !room.loaded) continue;
                    for (Member o : room.members.values()) if (o.out.stalled()) stalled.add(o);
                    due = dueCopy(room, now);
                    if (room.members.isEmpty()) {
                        if (now - room.emptySinceNanos >= lingerNanos && due == null && room.waitingCopy == null && !room.storingCopy) {
                            room.closed = true;
                            rooms.remove(room.itemId, room);
                        }
                    } else {
                        long idle = now - room.lastAppendNanos;
                        if (room.head > room.readableAsked && (idle >= readableIdleNanos || now - room.unaskedSinceNanos >= readableBusyNanos)
                                && writer(room) != null) {
                            askReadable(room);
                        }
                        if (room.grant != null && now - room.grant.atNanos() >= grantTimeoutNanos) {
                            room.grant = null;
                            room.nextGrantNanos = now + retryNanos;
                        }
                        if (room.grant == null && room.sinceCount > 0 && now >= room.nextGrantNanos && idle >= compactIdleNanos) {
                            Member w = writer(room);
                            if (w != null) grant(room, w, now);
                        }
                    }
                } finally {
                    room.lock.unlock();
                }
                if (due != null) storeLater(room, due);
                for (Member o : stalled) o.out.terminate("a send took longer than the limit");
            }
        } catch (RuntimeException e) {
            log.error("Document sweep failed", e); // a throw would cancel the schedule
        }
    }

    /** An item moved to another 업무 or changed hands changes who may write; a deleted one closes its document. */
    @EventListener
    public void onItems(ItemsChangedEvent e) {
        for (ItemDto d : e.result().changed()) {
            DocRoom room = rooms.get(d.id());
            if (room != null) room.facts = new Facts(d.id(), e.projectId(), d.type(), d.bizId(), d.createdBy(), d.ownerIds(), true);
        }
        for (ItemDto d : e.result().deleted()) {
            DocRoom room = rooms.get(d.id());
            if (room == null) continue;
            Facts f = room.facts;
            room.facts = new Facts(f.itemId(), f.projectId(), f.type(), f.bizId(), f.createdBy(), f.ownerIds(), false);
            // Not on this thread: it may still hold the batch's connection, and a room's lock holder may be waiting for one.
            Thread.ofVirtual().name("doc-gone-" + d.id()).start(() -> members(room).forEach(o -> o.out.close(GONE)));
        }
    }

    void closeHttpSession(String httpSessionId, CloseStatus status) {
        for (DocRoom room : rooms.values()) {
            for (Member o : members(room)) if (o.out.httpSessionId().equals(httpSessionId)) o.out.closeNow(status);
        }
    }

    private static List<Member> members(DocRoom room) {
        room.lock.lock();
        try {
            return List.copyOf(room.members.values());
        } finally {
            room.lock.unlock();
        }
    }

    // ---- for tests and the load test's measure

    /** Asks a writer in the room for its whole state now, as the threshold or the quiet would. False: no one to ask. */
    boolean compactNow(long itemId) {
        DocRoom room = rooms.get(itemId);
        if (room == null) return false;
        room.lock.lock();
        try {
            Member w = writer(room);
            if (w == null || room.grant != null || room.sinceCount == 0) return false;
            grant(room, w, System.nanoTime());
            return true;
        } finally {
            room.lock.unlock();
        }
    }

    /** Whether the document has a room in memory. */
    boolean open(long itemId) {
        return rooms.containsKey(itemId);
    }

    /** On shutdown, the readable copies still waiting for the gap are stored: a restart would lose them. */
    @PreDestroy
    void storeWaiting() {
        for (DocRoom room : rooms.values()) {
            Copy copy;
            room.lock.lock();
            try {
                copy = room.waitingCopy;
                room.waitingCopy = null;
            } finally {
                room.lock.unlock();
            }
            if (copy == null) continue;
            try {
                store(room, copy);
            } catch (RuntimeException e) {
                log.error("Readable copy of document {} not stored", room.itemId, e);
            }
        }
    }

    /** A copy the sweep took, stored off its thread: the sweep goes on to the other rooms. */
    private void storeLater(DocRoom room, Copy copy) {
        Thread.ofVirtual().name("doc-readable").start(() -> {
            try {
                store(room, copy);
            } catch (RuntimeException e) {
                log.error("Readable copy of document {} not stored", room.itemId, e);
            }
        });
    }

    /** Forgets every room whose sockets are all gone and whose readable copy is stored, as the sweep does after a while. */
    void evictEmpty() {
        for (DocRoom room : rooms.values()) {
            room.lock.lock();
            try {
                if (!room.members.isEmpty() || room.waitingCopy != null || room.storingCopy) continue;
                room.closed = true;
                rooms.remove(room.itemId, room);
            } finally {
                room.lock.unlock();
            }
        }
    }
}
