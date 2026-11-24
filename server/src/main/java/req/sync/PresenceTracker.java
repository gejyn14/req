package req.sync;

import jakarta.annotation.PreDestroy;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import req.sync.SyncMessages.PresenceUser;

/**
 * Who focuses which cell, per list. A change marks the list dirty; it is flushed as the full {@code users} array to
 * the list's subscribers at most once per {@value #FLUSH_INTERVAL_MS}ms. A user with several sockets on one list shows
 * once, at their latest focus.
 */
@Component
public class PresenceTracker {

    public static final List<String> PALETTE = List.of("#d9480f", "#7048e8", "#2b8a3e", "#c2255c", "#1971c2", "#e67700",
            "#0c8599", "#5f3dc4", "#a61e4d", "#364fc7");
    static final long FLUSH_INTERVAL_MS = 100;
    private static final Logger log = LoggerFactory.getLogger(PresenceTracker.class);

    public static String color(long userId) {
        return PALETTE.get((int) Math.floorMod(userId, (long) PALETTE.size()));
    }

    private record Focus(long userId, String name, Long item, String field, long seq) {}

    /** Guarded by its own monitor. A retired one has been dropped from {@code lists} and takes no more focus. */
    private static final class ListPresence {
        final Map<String, Focus> bySession = new HashMap<>();
        long nextFlushNanos = System.nanoTime();
        boolean scheduled;
        boolean retired;
    }

    private final ListHub hub;
    private final SyncMessages messages;
    private final ConcurrentHashMap<ListKey, ListPresence> lists = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Set<ListKey>> listsBySession = new ConcurrentHashMap<>();
    private final AtomicLong seq = new AtomicLong();
    private final ScheduledExecutorService flusher =
            Executors.newSingleThreadScheduledExecutor(Thread.ofVirtual().name("ws-presence").factory());
    /** Test seam: runs inside {@link #focus} between recording the list for the socket and storing the focus. */
    volatile Runnable beforeFocusStored = () -> {};

    public PresenceTracker(ListHub hub, SyncMessages messages) {
        this.hub = hub;
        this.messages = messages;
    }

    @PreDestroy
    void stop() {
        flusher.shutdownNow();
    }

    /** The socket's user is on {@code item}/{@code field} of the list; {@code item == null} is in the list on no cell. */
    void focus(Outbound out, ListKey key, long userId, String name, Long item, String field) {
        listsBySession.computeIfAbsent(out.id(), id -> ConcurrentHashMap.newKeySet()).add(key);
        beforeFocusStored.run();
        Focus f = new Focus(userId, name, item, field, seq.incrementAndGet());
        while (true) {
            ListPresence lp = lists.computeIfAbsent(key, k -> new ListPresence());
            synchronized (lp) {
                if (lp.retired) continue;
                lp.bySession.put(out.id(), f);
                schedule(key, lp);
                break;
            }
        }
        if (out.isClosed()) { // closed meanwhile: its cleanup may have run before this focus was stored
            drop(out.id(), key);
            listsBySession.remove(out.id());
        }
    }

    /** The socket left the list. */
    void leave(Outbound out, ListKey key) {
        Set<ListKey> keys = listsBySession.get(out.id());
        if (keys != null) keys.remove(key);
        drop(out.id(), key);
    }

    /** The socket closed. */
    void remove(Outbound out) {
        Set<ListKey> keys = listsBySession.remove(out.id());
        if (keys != null) keys.forEach(k -> drop(out.id(), k));
    }

    /** A socket joined the list: send its presence again soon so the newcomer sees it. */
    void refresh(ListKey key) {
        ListPresence lp = lists.get(key);
        if (lp == null) return;
        synchronized (lp) {
            if (!lp.bySession.isEmpty()) schedule(key, lp);
        }
    }

    private void drop(String sessionId, ListKey key) {
        ListPresence lp = lists.get(key);
        if (lp == null) return;
        synchronized (lp) {
            if (lp.bySession.remove(sessionId) != null) schedule(key, lp);
        }
    }

    /** Holding lp's monitor. */
    private void schedule(ListKey key, ListPresence lp) {
        if (lp.scheduled) return;
        lp.scheduled = true;
        long delay = Math.max(0, lp.nextFlushNanos - System.nanoTime());
        flusher.schedule(() -> flush(key, lp), delay, TimeUnit.NANOSECONDS);
    }

    private void flush(ListKey key, ListPresence lp) {
        try {
            List<PresenceUser> users;
            synchronized (lp) {
                lp.scheduled = false;
                lp.nextFlushNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(FLUSH_INTERVAL_MS);
                users = users(lp);
                if (users.isEmpty()) flusher.schedule(() -> retireIfIdle(key, lp), FLUSH_INTERVAL_MS, TimeUnit.MILLISECONDS);
            }
            hub.publish(List.of(key), messages.presence(key, users));
        } catch (RuntimeException e) {
            log.error("Presence flush of {} failed", key, e);
        }
    }

    /** Drops an empty list once its interval has passed, so a new one cannot flush sooner than the interval allows. */
    private void retireIfIdle(ListKey key, ListPresence lp) {
        synchronized (lp) {
            if (!lp.bySession.isEmpty() || lp.scheduled) return;
            lp.retired = true;
            lists.remove(key, lp);
        }
    }

    private static List<PresenceUser> users(ListPresence lp) {
        Map<Long, Focus> latest = new HashMap<>();
        for (Focus f : lp.bySession.values()) latest.merge(f.userId(), f, (a, b) -> a.seq() >= b.seq() ? a : b);
        return latest.values().stream().sorted(Comparator.comparingLong(Focus::userId))
                .map(f -> new PresenceUser(f.userId(), f.name(), color(f.userId()), f.item(), f.field())).toList();
    }
}
