package req.sync;

import jakarta.annotation.PreDestroy;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import req.analysis.AnalysisChangedEvent;
import req.attachment.AttachmentsChangedEvent;
import req.comment.CommentsChangedEvent;
import req.diagram.Diagram;
import req.diagram.DiagramListChangedEvent;
import req.flow.FlowChangedEvent;
import req.impact.ImpactChangedEvent;
import req.inbox.InboxChangedEvent;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.item.ItemService;
import req.item.ItemsChangedEvent;
import req.link.LinkView;
import req.link.LinksChangedEvent;
import req.meta.ItemType;
import req.template.TemplateChangedEvent;

/**
 * The open sockets, the lists each one subscribes to, and the fan-out of committed changes to them.
 *
 * <p>A changed item goes to its type's whole list and, for a child, to its parent's child list; a list with more than
 * {@value #RELOAD_THRESHOLD} changed items in one event gets {@code reload} instead. A link change goes to the lists of
 * both ends; a template change to every list of its type; an item's comment and attachment counts to the same lists as its changes. Each message is serialized once and the same instance is
 * queued on every recipient's {@link Outbound}, so the committing thread never waits on a socket. Listeners log their
 * failures and never throw: an exception from an after-commit listener would surface in the caller of the change.
 *
 * <p>Locking: {@code sessions} is always entered before {@code subscribers}, never the other way.
 */
@Component
public class ListHub {

    static final int RELOAD_THRESHOLD = 500;
    private static final Logger log = LoggerFactory.getLogger(ListHub.class);

    private final SyncMessages messages;
    private final ItemService items;
    private final int sendTimeLimitMs;
    private final int queueLimit;
    /**
     * Live sockets and the lists each is subscribed to, with how many of the socket's views subscribed: two views of one
     * list on one socket (a drawing and its side form) each send sub and unsub, and only the last unsub leaves the list.
     */
    private final ConcurrentHashMap<Outbound, Map<ListKey, Integer>> sessions = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<ListKey, Set<Outbound>> subscribers = new ConcurrentHashMap<>();
    /** Live sockets by user: a push to one user is a lookup, never a scan. */
    private final ConcurrentHashMap<Long, Set<Outbound>> byUser = new ConcurrentHashMap<>();
    private final ScheduledExecutorService sweeper = Executors.newSingleThreadScheduledExecutor(Thread.ofVirtual().name("ws-sweep").factory());

    public ListHub(SyncMessages messages, ItemService items, @Value("${req.sync.send-time-limit-ms:5000}") int sendTimeLimitMs,
            @Value("${req.sync.queue-limit:1000}") int queueLimit) {
        this.messages = messages;
        this.items = items;
        this.sendTimeLimitMs = sendTimeLimitMs;
        this.queueLimit = queueLimit;
        long period = Math.clamp(sendTimeLimitMs / 4, 25, 1000);
        sweeper.scheduleWithFixedDelay(this::sweep, period, period, TimeUnit.MILLISECONDS);
    }

    @PreDestroy
    void stop() {
        sweeper.shutdownNow();
    }

    /** Registers a new socket; {@code onClosed} must end in {@link #remove}. */
    Outbound open(WebSocketSession ws, long userId, String httpSessionId, Consumer<Outbound> onClosed) {
        Outbound out = new Outbound(ws, userId, httpSessionId, sendTimeLimitMs, queueLimit, onClosed);
        sessions.put(out, new ConcurrentHashMap<>());
        byUser.computeIfAbsent(userId, u -> ConcurrentHashMap.newKeySet()).add(out);
        return out;
    }

    /** Forgets the socket and all its subscriptions. */
    void remove(Outbound out) {
        Map<ListKey, Integer> keys = sessions.remove(out);
        if (keys != null) keys.keySet().forEach(k -> leave(out, k));
        byUser.computeIfPresent(out.userId(), (u, set) -> {
            set.remove(out);
            return set.isEmpty() ? null : set;
        });
    }

    /** False when the socket has been closed meanwhile. */
    boolean subscribe(Outbound out, ListKey key) {
        return sessions.computeIfPresent(out, (o, keys) -> {
            keys.merge(key, 1, Integer::sum);
            subscribers.compute(key, (k, set) -> {
                Set<Outbound> s = set == null ? ConcurrentHashMap.newKeySet() : set;
                s.add(o);
                return s;
            });
            return keys;
        }) != null;
    }

    /** True when it was the socket's last subscription to the list, which the socket has now left. */
    boolean unsubscribe(Outbound out, ListKey key) {
        boolean[] left = {false};
        sessions.computeIfPresent(out, (o, keys) -> {
            Integer n = keys.get(key);
            if (n == null) return keys;
            if (n > 1) {
                keys.put(key, n - 1);
            } else {
                keys.remove(key);
                leave(o, key);
                left[0] = true;
            }
            return keys;
        });
        return left[0];
    }

    boolean isSubscribed(Outbound out, ListKey key) {
        Map<ListKey, Integer> keys = sessions.get(out);
        return keys != null && keys.containsKey(key);
    }

    int subscriberCount(ListKey key) {
        Set<Outbound> s = subscribers.get(key);
        return s == null ? 0 : s.size();
    }

    /** Queues the message once on every socket subscribed to any of the lists. */
    void publish(Collection<ListKey> keys, TextMessage m) {
        Set<Outbound> targets = new HashSet<>();
        for (ListKey k : keys) {
            Set<Outbound> s = subscribers.get(k);
            if (s != null) targets.addAll(s);
        }
        targets.forEach(o -> o.send(m));
    }

    /** Queues the message once on every socket subscribed to the list, except those in {@code except}. */
    void publish(ListKey key, TextMessage m, Set<Outbound> except) {
        Set<Outbound> s = subscribers.get(key);
        if (s == null) return;
        for (Outbound o : s) if (!except.contains(o)) o.send(m);
    }

    /**
     * Closes every socket opened under the HTTP session, on the calling thread. Synchronous on purpose: right after the
     * session listeners, Tomcat closes the same sockets itself with 1008, and the client must see our status.
     */
    void closeHttpSession(String httpSessionId, CloseStatus status) {
        for (Outbound o : sessions.keySet()) {
            if (o.httpSessionId().equals(httpSessionId)) o.closeNow(status);
        }
    }

    @EventListener
    public void onItems(ItemsChangedEvent e) {
        try {
            Map<ListKey, Changes> byList = new LinkedHashMap<>();
            for (ItemDto d : e.result().changed()) {
                for (ListKey k : listsOf(e.projectId(), d)) byList.computeIfAbsent(k, x -> new Changes()).items.add(d);
            }
            for (ItemDto d : e.result().deleted()) {
                for (ListKey k : listsOf(e.projectId(), d)) byList.computeIfAbsent(k, x -> new Changes()).deleted.add(d.id());
            }
            byList.forEach((k, c) -> {
                if (subscriberCount(k) == 0) return;
                publish(List.of(k), c.items.size() + c.deleted.size() > RELOAD_THRESHOLD ? messages.reload(k)
                        : messages.items(k, e.userId(), e.result().batchId(), c.items, c.deleted));
            });
        } catch (RuntimeException ex) {
            log.error("Could not broadcast item changes in project {}", e.projectId(), ex);
        }
    }

    @EventListener
    public void onLinks(LinksChangedEvent e) {
        try {
            Set<ListKey> keys = new HashSet<>();
            Map<ItemType, Boolean> byParent = new EnumMap<>(ItemType.class);
            List<Long> children = new ArrayList<>();
            for (ItemLabel end : e.ends()) {
                keys.add(new ListKey(e.projectId(), end.type(), null));
                if (end.type().parent() != null && byParent.computeIfAbsent(end.type(), t -> watchedByParent(e.projectId(), t))) {
                    children.add(end.id());
                }
            }
            // A child end's parent's child list too, read for every child at once: a pasted column is hundreds of ends.
            if (!children.isEmpty()) {
                for (ItemDto it : items.get(children)) if (it.parentId() != null) keys.add(new ListKey(e.projectId(), it.type(), it.parentId()));
            }
            if (keys.stream().allMatch(k -> subscriberCount(k) == 0)) return;
            publish(keys, messages.links(e.added(), e.removed().stream().map(LinkView::id).toList(), e.ends()));
        } catch (RuntimeException ex) {
            log.error("Could not broadcast link changes in project {}", e.projectId(), ex);
        }
    }

    /** To the type's list: its ERD page lists the type's diagrams. */
    @EventListener
    public void onDiagramList(DiagramListChangedEvent e) {
        Diagram d = e.diagram();
        try {
            ListKey key = new ListKey(d.projectId(), d.type(), null);
            if (subscriberCount(key) == 0) return;
            publish(List.of(key), messages.diagrams(key, d, e.deleted()));
        } catch (RuntimeException ex) {
            log.error("Could not broadcast the diagrams of {} in project {}", d.type(), d.projectId(), ex);
        }
    }

    @EventListener
    public void onComments(CommentsChangedEvent e) {
        try {
            List<ListKey> keys = itemLists(e.projectId(), e.type(), e.parentId());
            if (keys.stream().allMatch(k -> subscriberCount(k) == 0)) return;
            publish(keys, messages.comments(e.projectId(), e.type(), e.itemId(), e.counts()));
        } catch (RuntimeException ex) {
            log.error("Could not broadcast the comment counts of item {} in project {}", e.itemId(), e.projectId(), ex);
        }
    }

    @EventListener
    public void onFlow(FlowChangedEvent e) {
        try {
            List<ListKey> keys = itemLists(e.projectId(), e.type(), e.parentId());
            if (keys.stream().anyMatch(k -> subscriberCount(k) > 0)) publish(keys, messages.flow(e.projectId(), e.type(), e.itemId()));
            if (e.origins().isEmpty()) return;
            List<ListKey> origins = itemLists(e.projectId(), ItemType.BIZ_REQ, null);
            if (origins.stream().allMatch(k -> subscriberCount(k) == 0)) return;
            for (long origin : e.origins()) publish(origins, messages.flow(e.projectId(), ItemType.BIZ_REQ, origin));
        } catch (RuntimeException ex) {
            log.error("Could not broadcast the flow of item {} in project {}", e.itemId(), e.projectId(), ex);
        }
    }

    /** One analysis message per list that holds any of the items, with the marks of those items. */
    @EventListener
    public void onAnalysis(AnalysisChangedEvent e) {
        try {
            Map<ListKey, Map<Long, Object>> byList = new LinkedHashMap<>();
            for (AnalysisChangedEvent.Mark m : e.marks()) {
                Map<String, Object> mark = new LinkedHashMap<>();
                mark.put("unreviewed", m.unreviewed());
                mark.put("proposals", m.proposals());
                for (ListKey k : itemLists(e.projectId(), m.type(), m.parentId())) {
                    byList.computeIfAbsent(k, x -> new LinkedHashMap<>()).put(m.itemId(), mark);
                }
            }
            byList.forEach((k, marks) -> {
                if (subscriberCount(k) > 0) publish(List.of(k), messages.analysis(e.projectId(), k.type(), marks));
            });
        } catch (RuntimeException ex) {
            log.error("Could not broadcast the 현행 분석 marks in project {}", e.projectId(), ex);
        }
    }

    /** One impact message per list that holds any of the items, with the counts of those items. */
    @EventListener
    public void onImpact(ImpactChangedEvent e) {
        try {
            Map<ListKey, Map<Long, Integer>> byList = new LinkedHashMap<>();
            for (ImpactChangedEvent.ItemCount c : e.counts()) {
                for (ListKey k : itemLists(e.projectId(), c.type(), c.parentId())) {
                    byList.computeIfAbsent(k, x -> new LinkedHashMap<>()).put(c.itemId(), c.count());
                }
            }
            byList.forEach((k, counts) -> {
                if (subscriberCount(k) > 0) publish(List.of(k), messages.impact(e.projectId(), k.type(), counts));
            });
        } catch (RuntimeException ex) {
            log.error("Could not broadcast the 영향확인 counts in project {}", e.projectId(), ex);
        }
    }

    /** Each user's unread count, with their newest note when one was written, goes to every socket of that user, and to no one else. */
    @EventListener
    public void onInbox(InboxChangedEvent e) {
        try {
            e.unreadByUser().forEach((user, unread) -> {
                Set<Outbound> s = byUser.get(user);
                if (s == null) return;
                TextMessage m = messages.inbox(e.projectId(), unread, e.newestByUser().get(user));
                for (Outbound o : s) o.send(m);
            });
        } catch (RuntimeException ex) {
            log.error("Could not push the unread notifications in project {}", e.projectId(), ex);
        }
    }

    @EventListener
    public void onAttachments(AttachmentsChangedEvent e) {
        try {
            List<ListKey> keys = itemLists(e.projectId(), e.type(), e.parentId());
            if (keys.stream().allMatch(k -> subscriberCount(k) == 0)) return;
            publish(keys, messages.attachments(e.projectId(), e.type(), e.itemId(), e.count()));
        } catch (RuntimeException ex) {
            log.error("Could not broadcast the attachment count of item {} in project {}", e.itemId(), e.projectId(), ex);
        }
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onTemplate(TemplateChangedEvent e) {
        try {
            List<ListKey> keys = new ArrayList<>();
            for (ListKey k : subscribers.keySet()) if (k.projectId() == e.projectId() && k.type() == e.type()) keys.add(k);
            if (!keys.isEmpty()) publish(keys, messages.template(e.projectId(), e.type(), e.version()));
        } catch (RuntimeException ex) {
            log.error("Could not broadcast the template change of {} in project {}", e.type(), e.projectId(), ex);
        }
    }

    private void leave(Outbound o, ListKey key) {
        subscribers.computeIfPresent(key, (k, set) -> {
            set.remove(o);
            return set.isEmpty() ? null : set;
        });
    }

    private void sweep() {
        try {
            for (Outbound o : sessions.keySet()) {
                if (o.stalled()) o.terminate("a send took longer than " + sendTimeLimitMs + "ms");
            }
        } catch (RuntimeException e) {
            log.error("WebSocket sweep failed", e); // a throw would cancel the schedule
        }
    }

    private static List<ListKey> listsOf(long projectId, ItemDto d) {
        return itemLists(projectId, d.type(), d.parentId());
    }

    /** An item's type list and, for a child, its parent's child list. */
    private static List<ListKey> itemLists(long projectId, ItemType type, Long parentId) {
        ListKey all = new ListKey(projectId, type, null);
        return parentId == null ? List.of(all) : List.of(all, new ListKey(projectId, type, parentId));
    }

    private boolean watchedByParent(long projectId, ItemType type) {
        for (ListKey k : subscribers.keySet()) if (k.projectId() == projectId && k.type() == type && k.parentId() != null) return true;
        return false;
    }

    private static final class Changes {
        final List<ItemDto> items = new ArrayList<>();
        final List<Long> deleted = new ArrayList<>();
    }
}
