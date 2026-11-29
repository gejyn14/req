package req.inbox;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserPrincipal;
import req.change.Summary;
import req.common.ApiException;
import req.inbox.InboxRepository.Cursor;
import req.inbox.InboxRepository.Row;
import req.item.ItemLabel;

/**
 * The bell's notifications: the one writer of their rows ({@link #write}), and what a user reads and marks read.
 * {@link #write} is where "never the actor" and "never a deactivated user" hold for every kind.
 */
@Service
public class Inbox {

    static final int PAGE = 50;
    static final Duration KEEP_READ = Duration.ofDays(90);
    private static final Logger log = LoggerFactory.getLogger(Inbox.class);
    /** The order of notification_coalesce's key: two writers lock the rows they share in one order. */
    private static final Comparator<Note> ROW_ORDER = Comparator.comparingLong(Note::userId).thenComparing(Note::row)
            .thenComparingLong(Note::about).thenComparingLong(Note::itemId);

    private final InboxRepository repo;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final TransactionTemplate tx;

    public Inbox(InboxRepository repo, ApplicationEventPublisher events, Clock clock, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.events = events;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    /**
     * In the caller's transaction (IllegalStateException without one). Drops notes to their own actor and to deactivated
     * users; writes the rest in {@link #ROW_ORDER}; after the
     * commit tells each touched user's sockets the unread count then, and their newest unread note.
     */
    public void write(Collection<Note> notes) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) throw new IllegalStateException("write needs the caller's transaction");
        List<Note> addressed = notes.stream().filter(n -> n.userId() != n.actorId()).toList();
        if (addressed.isEmpty()) return;
        Set<Long> active = repo.active(addressed.stream().map(Note::userId).distinct().toList());
        List<InboxRepository.Write> rows = merged(addressed.stream().filter(n -> active.contains(n.userId())).toList());
        Map<Long, Set<Long>> touched = new HashMap<>();
        for (InboxRepository.Touched t : repo.upsert(rows)) touched.computeIfAbsent(t.projectId(), k -> new TreeSet<>()).add(t.userId());
        publishAfterCommit(touched, true);
    }

    /**
     * One note per coalescing (user, {@link Note#row}, {@link Note#about}), since one statement may not update a row
     * twice: counts add, or the newest replaces them for REPLACE_COUNT; the newest gives the item, the actor and the time;
     * details are joined, the newest's keys winning. A new row starts at the oldest note it counts.
     */
    private static List<InboxRepository.Write> merged(List<Note> notes) {
        Map<List<Object>, Note> byKey = new LinkedHashMap<>();
        Map<List<Object>, Instant> since = new HashMap<>();
        List<InboxRepository.Write> out = new ArrayList<>();
        for (Note n : notes) {
            if (!n.kind().coalesces()) {
                out.add(new InboxRepository.Write(n, n.at()));
                continue;
            }
            List<Object> key = List.of(n.userId(), n.row(), n.about());
            byKey.merge(key, n, Inbox::combine);
            since.merge(key, n.at(), (a, b) -> a.isBefore(b) ? a : b);
        }
        byKey.forEach((key, n) -> out.add(new InboxRepository.Write(n, since.get(key))));
        out.sort(Comparator.comparing(InboxRepository.Write::note, ROW_ORDER));
        return out;
    }

    /** Two notes of one unread row; of two kinds, the row's own (Note#row) gives the kind and the count, as in the upsert. */
    private static Note combine(Note a, Note b) {
        Note newer = b.at().isBefore(a.at()) ? a : b;
        Note older = newer == a ? b : a;
        NoteKind kind = a.kind() == b.kind() ? a.kind() : a.row();
        Note counted = a.kind() != b.kind() ? (a.kind() == kind ? a : b) : newer;
        boolean adds = a.kind() == b.kind() && kind.repeat() == NoteKind.Repeat.ADD_COUNT;
        int count = adds ? a.count() + b.count() : counted.count();
        Map<String, Object> detail = new LinkedHashMap<>(older.detail());
        detail.putAll(newer.detail());
        Summary summary = kind.repeat() == NoteKind.Repeat.REPLACE_COUNT ? counted.summary() : Summary.join(older.summary(), newer.summary());
        return new Note(newer.userId(), newer.projectId(), kind, newer.itemId(), newer.actorId(), count, newer.at(), detail, summary);
    }

    /** Newest first, {@value #PAGE} a page; {@code before} is the previous page's {@code next}. 400 for any other text. */
    public InboxPage page(UserPrincipal u, long projectId, String before) {
        Cursor after = before == null || before.isEmpty() ? null : Cursor.parse(before)
                .orElseThrow(() -> new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "잘못된 위치입니다."));
        List<Row> rows = repo.page(u.id(), projectId, after, PAGE + 1);
        List<Row> shown = rows.subList(0, Math.min(PAGE, rows.size()));
        String next = rows.size() > PAGE ? new Cursor(shown.getLast().at(), shown.getLast().id()).text() : null;
        return new InboxPage(views(shown), next, unread(u, projectId));
    }

    /** The rows as the bell draws them, a LINKED row's ends named as they are now (one read for all). */
    private List<NotificationView> views(List<Row> rows) {
        Set<Long> ids = new TreeSet<>();
        for (Row r : rows) {
            if (r.kind() != NoteKind.LINKED || r.summary() == null) continue;
            for (Summary.Line l : r.summary().lines()) {
                long[] e = ends(l);
                if (e != null) for (long id : e) ids.add(id);
            }
        }
        Map<Long, InboxRepository.Placed> placed = repo.placed(ids);
        return rows.stream().map(r -> NotificationView.of(r, placed)).toList();
    }

    /**
     * The links a LINKED note of the user's holds, by the item each landed on (a child's parent), in the order they came.
     * A line's key is {@code link:<type>:<the end it landed on>:<the other end>} ({@link Ask#linked}); its text starts with
     * the item's code, which the group names. A line whose item is gone is counted with the rest. 404 for a note that is not
     * the user's or not a LINKED one.
     */
    public LinkedNote links(UserPrincipal u, long notificationId) {
        Row r = repo.row(u.id(), notificationId).filter(x -> x.kind() == NoteKind.LINKED).orElseThrow(Inbox::notFound);
        List<Summary.Line> lines = r.summary() == null ? List.of() : r.summary().lines();
        List<long[]> ends = lines.stream().map(Inbox::ends).toList();
        Set<Long> ids = new TreeSet<>();
        for (long[] e : ends) if (e != null) for (long id : e) ids.add(id);
        Map<Long, InboxRepository.Placed> placed = repo.placed(ids);
        Map<Long, ItemLabel> roots = new LinkedHashMap<>();
        Map<Long, List<LinkedNote.Line>> byRoot = new HashMap<>();
        int gone = 0;
        for (int i = 0; i < lines.size(); i++) {
            InboxRepository.Placed landed = ends.get(i) == null ? null : placed.get(ends.get(i)[0]);
            if (landed == null) {
                gone++;
                continue;
            }
            ItemLabel root = landed.parent() == null ? landed.item() : landed.parent();
            roots.putIfAbsent(root.id(), root);
            Summary.Line l = lines.get(i);
            String what = l.what().indexOf(' ') < 0 ? l.what() : l.what().substring(l.what().indexOf(' ') + 1);
            InboxRepository.Placed other = placed.get(ends.get(i)[1]);
            byRoot.computeIfAbsent(root.id(), k -> new ArrayList<>()).add(new LinkedNote.Line(what, l.to(), other == null ? null : other.item()));
        }
        List<LinkedNote.Group> groups = roots.values().stream().map(root -> new LinkedNote.Group(root, byRoot.get(root.id()))).toList();
        int more = (r.summary() == null ? 0 : r.summary().more()) + gone;
        return new LinkedNote(r.id(), NotificationView.of(r, placed).summary(), r.at(), r.read(), groups, more);
    }

    /** The two ends a link line's key names, the one it landed on first; null for a key that names none. */
    private static long[] ends(Summary.Line line) {
        String[] k = line.key().split(":");
        if (k.length != 4 || !k[0].equals("link")) return null;
        try {
            return new long[] {Long.parseLong(k[2]), Long.parseLong(k[3])};
        } catch (NumberFormatException e) {
            return null;
        }
    }

    public int unread(UserPrincipal u, long projectId) {
        return repo.unread(projectId, List.of(u.id())).get(u.id());
    }

    /** 404 when the notification is not the user's. Reading one already read changes nothing. */
    public void read(UserPrincipal u, long notificationId) {
        tx.executeWithoutResult(s -> {
            long projectId = repo.projectOf(u.id(), notificationId).orElseThrow(Inbox::notFound);
            if (repo.read(u.id(), notificationId, clock.instant()) > 0) publishAfterCommit(Map.of(projectId, Set.of(u.id())), false);
        });
    }

    public void readAll(UserPrincipal u, long projectId) {
        tx.executeWithoutResult(s -> {
            if (repo.readAll(u.id(), projectId, clock.instant()) > 0) publishAfterCommit(Map.of(projectId, Set.of(u.id())), false);
        });
    }

    /**
     * In the caller's transaction, after 영향확인 flags were cleared: the user's unread IMPACT notes of these sources take
     * the open counts given, and one at 0 is read.
     */
    public void recountImpact(long userId, long projectId, Map<Long, Integer> openBySource) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) throw new IllegalStateException("recountImpact needs the caller's transaction");
        if (repo.recountImpact(userId, projectId, openBySource, clock.instant()) > 0) publishAfterCommit(Map.of(projectId, Set.of(userId)), false);
    }

    /**
     * In the caller's transaction: what a note asked of its user is done (a 확인요청 answered), so the users' unread notes
     * of the kind on those items are read.
     */
    public void done(long projectId, NoteKind kind, Map<Long, Set<Long>> itemsByUser) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) throw new IllegalStateException("done needs the caller's transaction");
        Set<Long> users = repo.readOf(kind, itemsByUser, clock.instant());
        if (!users.isEmpty()) publishAfterCommit(Map.of(projectId, users), false);
    }

    /**
     * In the caller's transaction: the unread reminders whose wait is over are read, so the bell never asks for what was
     * answered or confirmed meanwhile (a round ended by a cancel, an item deleted).
     */
    void settleReminders() {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) throw new IllegalStateException("settleReminders needs the caller's transaction");
        Map<Long, Set<Long>> touched = new HashMap<>();
        for (InboxRepository.Touched t : repo.readSettledReminders(clock.instant())) touched.computeIfAbsent(t.projectId(), k -> new TreeSet<>()).add(t.userId());
        publishAfterCommit(touched, false);
    }

    /** Read notifications older than {@link #KEEP_READ}; the count deleted. */
    @Scheduled(cron = "0 40 3 * * *", zone = "Asia/Seoul")
    public int purge() {
        int n = repo.purge(clock.instant().minus(KEEP_READ));
        if (n > 0) log.info("Deleted {} notifications read more than {} days ago", n, KEEP_READ.toDays());
        return n;
    }

    /**
     * The count, and with {@code newest} each user's newest unread note, are read after the commit, not inside the
     * transaction, so they include what another lane committed for the same user meanwhile.
     */
    private void publishAfterCommit(Map<Long, Set<Long>> usersByProject, boolean newest) {
        if (usersByProject.isEmpty()) return;
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                usersByProject.forEach((projectId, users) -> {
                    try {
                        Map<Long, NotificationView> notes = new HashMap<>();
                        if (newest) {
                            Map<Long, Row> rows = repo.newestUnread(projectId, users);
                            List<Long> order = List.copyOf(rows.keySet());
                            List<NotificationView> views = views(order.stream().map(rows::get).toList());
                            for (int i = 0; i < order.size(); i++) notes.put(order.get(i), views.get(i));
                        }
                        events.publishEvent(new InboxChangedEvent(projectId, repo.unread(projectId, users), notes));
                    } catch (RuntimeException e) {
                        log.error("Could not tell {} users of project {} their unread notifications", users.size(), projectId, e);
                    }
                });
            }
        });
    }

    static ApiException notFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "알림을 찾을 수 없습니다.");
    }
}
