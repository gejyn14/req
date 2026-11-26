package req.sync;

import jakarta.annotation.PreDestroy;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.TextMessage;
import req.sync.SyncMessages.PresenceMove;
import req.sync.SyncMessages.PresenceUser;

/**
 * Who focuses which cell, per list. A change marks the list dirty; at most once per {@value #FLUSH_INTERVAL_MS}ms the
 * list's subscribers are sent what changed since the last flush: who joined (with name and color), who moved to which
 * cell, who left. A socket that has just subscribed gets the whole list instead, even an empty one. A user with several
 * sockets on one list shows once, at their latest focus.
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
        /** The users as the list's subscribers were last told, by id. */
        Map<Long, PresenceUser> sent = Map.of();
        /** Sockets subscribed since the last flush, by socket id: they get the whole list, not what changed. */
        final Map<String, Outbound> newcomers = new HashMap<>();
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

    /**
     * The socket joined the list: it gets the whole list soon, empty when nobody is on it. A client that reconnects
     * may still show who was there before it dropped, and only a whole list takes them away.
     */
    void refresh(Outbound out, ListKey key) {
        while (true) {
            ListPresence lp = lists.computeIfAbsent(key, k -> new ListPresence());
            synchronized (lp) {
                if (lp.retired) continue;
                lp.newcomers.put(out.id(), out);
                schedule(key, lp);
                return;
            }
        }
    }

    private void drop(String sessionId, ListKey key) {
        ListPresence lp = lists.get(key);
        if (lp == null) return;
        synchronized (lp) {
            lp.newcomers.remove(sessionId);
            if (lp.bySession.remove(sessionId) != null) schedule(key, lp);
        }
    }

    /** Holding lp's monitor. */
    private void schedule(ListKey key, ListPresence lp) {
        // stopping: Tomcat closes the sockets after this bean is gone, and the sockets left have nobody to tell
        if (lp.scheduled || flusher.isShutdown()) return;
        lp.scheduled = true;
        long delay = Math.max(0, lp.nextFlushNanos - System.nanoTime());
        flusher.schedule(() -> flush(key, lp), delay, TimeUnit.NANOSECONDS);
    }

    /**
     * Sends what changed since the last flush to the list's sockets, and the whole list to its newcomers. One thread runs
     * every flush, so each socket gets its presence messages in order: a newcomer that also got the change of the flush
     * before its whole list is set right by that list.
     */
    private void flush(ListKey key, ListPresence lp) {
        try {
            List<PresenceUser> users;
            Map<Long, PresenceUser> before;
            List<Outbound> newcomers;
            synchronized (lp) {
                lp.scheduled = false;
                lp.nextFlushNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(FLUSH_INTERVAL_MS);
                users = users(lp);
                before = lp.sent;
                lp.sent = byId(users);
                newcomers = List.copyOf(lp.newcomers.values());
                lp.newcomers.clear();
                if (users.isEmpty()) flusher.schedule(() -> retireIfIdle(key, lp), FLUSH_INTERVAL_MS, TimeUnit.MILLISECONDS);
            }
            TextMessage change = change(key, before, users);
            if (change != null) hub.publish(key, change, Set.copyOf(newcomers));
            if (!newcomers.isEmpty()) {
                TextMessage all = messages.presence(key, users);
                newcomers.forEach(o -> o.send(all));
            }
        } catch (RuntimeException e) {
            log.error("Presence flush of {} failed", key, e);
        }
    }

    /** Who joined (or changed name or color), who moved, who left; null when nothing did. */
    private TextMessage change(ListKey key, Map<Long, PresenceUser> before, List<PresenceUser> now) {
        List<PresenceUser> joined = new ArrayList<>();
        List<PresenceMove> moved = new ArrayList<>();
        for (PresenceUser u : now) {
            PresenceUser was = before.get(u.id());
            if (was == null || !was.name().equals(u.name()) || !was.color().equals(u.color())) {
                joined.add(u);
            } else if (!Objects.equals(was.item(), u.item()) || !Objects.equals(was.field(), u.field())) {
                moved.add(new PresenceMove(u.id(), u.item(), u.field()));
            }
        }
        Map<Long, PresenceUser> after = byId(now);
        List<Long> left = before.keySet().stream().filter(id -> !after.containsKey(id)).sorted().toList();
        if (joined.isEmpty() && moved.isEmpty() && left.isEmpty()) return null;
        return messages.presenceChange(key, joined, moved, left);
    }

    private static Map<Long, PresenceUser> byId(List<PresenceUser> users) {
        Map<Long, PresenceUser> out = new LinkedHashMap<>();
        for (PresenceUser u : users) out.put(u.id(), u);
        return out;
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
