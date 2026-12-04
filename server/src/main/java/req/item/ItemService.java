package req.item;

import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionCallback;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserPrincipal;
import req.change.Cause;
import req.change.ChangeLog;
import req.change.Origin;
import req.common.ApiException;
import req.item.ItemRepository.HistoryRow;
import req.link.ItemRef;
import req.mention.MentionIndex;
import req.meta.ItemType;
import req.project.Permissions;
import req.template.TemplateContexts;
import req.template.TemplateService;

/**
 * Items and the batches that change them.
 *
 * <p>A batch runs in one transaction and applies whatever it can: each refused cell, create, delete, restore or move
 * becomes a {@link Rejection} (FORBIDDEN, NOT_FOUND, UNKNOWN_FIELD, DUPLICATE_CODE, INVALID_PARENT, INVALID_POSITION or a
 * coercion code) and the rest still applies. Permission is checked per cell against the locked row's current 업무 and
 * creator. Each edit writes only its own column or JSON key, bumps {@code version} and {@code updated_*}, recomputes
 * {@code search_text} and records one history row; unchanged values are skipped.
 *
 * <p>The status of 현업 and BA 요구사항 is no person's cell (P1): after the same-value skip, a cell edit of it is refused
 * STATUS_READ_ONLY, and a create starts at 작성중 (a differing status value is refused the same way). Only
 * {@link #applyFlow}, which req.flow calls under its own locks, writes it (and the status of a roll-up's parent).
 *
 * <p>A 산출물's status cell moves as req.flow.Transitions says, checked here for every person's batch whichever way it
 * came: into 작성완료 only with every 필수 칸 filled (BLANK_REQUIRED), out of it only with the edit's {@code reason}
 * (REASON_REQUIRED), which becomes the person's row comment in the same transaction ({@link ReasonGiven}). A batch's
 * status cells go after its other cells, so a row filled and moved in one batch is checked as filled.
 *
 * <p>Creates: a blank code gets the type's automatic code; a child takes its parent's 업무; otherwise a missing 업무
 * defaults to the creator's first assigned 업무 (GOAL may stay without one). Changing a parent's 업무 moves its children
 * in the same batch; deleting a parent deletes its live children, and restoring it brings back the ones deleted with it.
 *
 * <p>Locks, always taken in this order so two batches cannot deadlock: (1) every touched item row and the children of
 * items whose 업무 changes or that are deleted or restored, {@code for update} in ascending id order; (2) a transaction
 * advisory lock per list (project, type, parent) whose codes or sort keys the batch writes, in key order; (3) the
 * {@code code_seq} rows of the types that get automatic codes, in type-name order. The work itself is in {@link BatchRun}.
 *
 * <p>What a batch changed is queued for the reactors ({@link ChangeLog}) in the batch's transaction, after its history:
 * a try that rolls back queues nothing, and an import's changes are marked {@link Origin#IMPORT}.
 */
@Service
public class ItemService {

    /** Creates plus edits one client batch (REST or WebSocket) may carry. */
    public static final int MAX_CELLS = 10_000;

    private final ItemRepository repo;
    private final BatchRun.Deps deps;
    private final Clock clock;
    private final TransactionTemplate tx;

    private volatile Duration lockTimeout;
    private volatile Duration lockDeadline;

    public ItemService(ItemRepository repo, TemplateService templates, TemplateContexts lookups, Permissions permissions, CodeGenerator codes,
            ApplicationEventPublisher events, ChangeLog changes, MentionIndex mentions, Clock clock, PlatformTransactionManager txManager,
            @Value("${req.batch.lock-timeout:200ms}") Duration lockTimeout, @Value("${req.batch.lock-deadline:30s}") Duration lockDeadline) {
        this.repo = repo;
        this.deps = new BatchRun.Deps(repo, templates, lookups, permissions, codes, events, changes, mentions);
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
        lockWaits(lockTimeout, lockDeadline);
    }

    /** {@code req.batch.lock-timeout} and {@code req.batch.lock-deadline}; tests shorten them. */
    void lockWaits(Duration timeout, Duration deadline) {
        this.lockTimeout = timeout;
        this.lockDeadline = deadline;
    }

    /** The answer to a client batch that could not get its locks before {@code req.batch.lock-deadline}. */
    public static final String BUSY = "BUSY";
    /** P1: a person's change of a 현업 or BA 요구사항's status, refused per cell; the item's 진행 actions move it. */
    public static final String STATUS_READ_ONLY = "STATUS_READ_ONLY";
    public static final String STATUS_BY_FLOW = "상태는 진행 버튼으로만 바꿀 수 있습니다.";

    /**
     * A client batch: more than {@link #MAX_CELLS} creates plus edits is refused with 413 BATCH_TOO_LARGE.
     *
     * <p>It waits at most {@code req.batch.lock-timeout} at a time for a lock another transaction holds (an import holds
     * its lists for as long as it runs). Then its transaction rolls back, so the connection goes back to the pool, and it
     * pauses (see {@link #MAX_PAUSE_MS}) and runs again from the start, until {@code req.batch.lock-deadline} has passed:
     * then 503 {@value #BUSY}.
     * Inside a caller's transaction it joins that and waits as long as it takes, like {@link #applyImport}.
     */
    public BatchResult apply(UserPrincipal u, long projectId, Batch b) {
        return apply(u, projectId, b, true);
    }

    /** {@link #apply} whose edits never go on with the person's edit of minutes ago: a restore is a change of its own. */
    BatchResult applyAlone(UserPrincipal u, long projectId, Batch b) {
        return apply(u, projectId, b, false);
    }

    private BatchResult apply(UserPrincipal u, long projectId, Batch b, boolean continues) {
        if (b.creates().size() + b.edits().size() > MAX_CELLS) {
            throw new ApiException(HttpStatus.CONTENT_TOO_LARGE, "BATCH_TOO_LARGE", "한 번에 10,000칸까지 바꿀 수 있습니다.");
        }
        Writer w = new Writer.Person(u, Origin.USER, continues, null);
        if (TransactionSynchronizationManager.isActualTransactionActive()) return run(w, projectId, b);
        return withLockRetry(status -> new BatchRun(deps, w, projectId, clock.instant(), status).run(b));
    }

    /**
     * Runs {@code work} in a transaction of its own that waits at most {@code req.batch.lock-timeout} for any one lock, and
     * again from the start after a pause while the wait times out, as {@link #apply} does; 503 {@value #BUSY} after
     * {@code req.batch.lock-deadline}. Every write of {@code work} must be redone by a retry, and every side effect must wait
     * for the commit.
     */
    public <T> T withLockRetry(TransactionCallback<T> work) {
        Duration timeout = lockTimeout;
        long deadline = System.nanoTime() + lockDeadline.toNanos();
        long pause = Math.max(1, 2 * timeout.toMillis());
        long maxPause = Math.max(MAX_PAUSE_MS, 4 * timeout.toMillis());
        while (true) {
            long left = deadline - System.nanoTime();
            Duration wait = left < timeout.toNanos() ? Duration.ofNanos(Math.max(left, Duration.ofMillis(1).toNanos())) : timeout;
            try {
                return tx.execute(status -> {
                    repo.lockTimeout(wait);
                    return work.doInTransaction(status);
                });
            } catch (RuntimeException e) {
                if (!lockTimedOut(e)) throw e;
            }
            left = deadline - System.nanoTime();
            if (left <= 0) throw busy();
            long ms = Math.min(pause + ThreadLocalRandom.current().nextLong(pause / 4 + 1), Duration.ofNanos(left).toMillis() + 1);
            pause = Math.min(pause * 2, maxPause);
            try {
                Thread.sleep(ms); // a virtual thread: no connection and no carrier thread held meanwhile
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw busy();
            }
        }
    }

    /**
     * Pauses between tries start at twice the lock-timeout, double each time and stop growing at this or at four times
     * the lock-timeout, whichever is longer; each gets up to a quarter more at random. So a long wait holds a connection
     * about a ninth of the time (200 ms tries, 1.6-2 s pauses), and a batch notices a released list within about 2 s.
     */
    static final long MAX_PAUSE_MS = 1_600;

    private static ApiException busy() {
        return new ApiException(HttpStatus.SERVICE_UNAVAILABLE, BUSY, "다른 작업이 끝나기를 기다리는 중입니다. 잠시 뒤 다시 해 보세요.");
    }

    /** PostgreSQL's lock_not_available (55P03): a lock wait ran past {@code lock_timeout}. */
    private static boolean lockTimedOut(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause() == t ? null : t.getCause()) {
            if (t instanceof SQLException sql && "55P03".equals(sql.getSQLState())) return true;
        }
        return false;
    }

    /**
     * An Excel import: the same rules as {@link #apply} without the size limit. Joins the caller's transaction when there
     * is one, and waits for its locks as long as it takes. After commit an {@link ItemsChangedEvent} is published.
     */
    public BatchResult applyImport(UserPrincipal u, long projectId, Batch b) {
        return run(new Writer.Person(u, Origin.IMPORT, false, null), projectId, b);
    }

    /**
     * A 현행 분석 import's batch: {@link #applyImport} whose history rows carry {@code cause} (the run), so 이력 says which
     * run wrote what and no row of it continues a person's edit or is continued by one.
     */
    public BatchResult applyAnalysis(UserPrincipal u, long projectId, Batch b, String cause) {
        return run(new Writer.Person(u, Origin.IMPORT, false, cause), projectId, b);
    }

    /**
     * A person's batch with a cause on its history rows (a 현행 분석 proposal applied): {@link #apply}'s rules and lock waits,
     * told as their own change, never continued.
     */
    public BatchResult applyWithCause(UserPrincipal u, long projectId, Batch b, String cause) {
        Writer w = new Writer.Person(u, Origin.USER, false, cause);
        if (TransactionSynchronizationManager.isActualTransactionActive()) return run(w, projectId, b);
        return withLockRetry(status -> new BatchRun(deps, w, projectId, clock.instant(), status).run(b));
    }

    private BatchResult run(Writer w, long projectId, Batch b) {
        return tx.execute(status -> new BatchRun(deps, w, projectId, clock.instant(), status).run(b));
    }

    /**
     * The one writer of the status of 현업 and BA 요구사항 (P1), and of the roll-ups' parents (RFP 요구사항), for req.flow alone:
     * FlowCallersTest fails the build for any other caller. In the caller's transaction (IllegalStateException without one), which must hold the items' row locks
     * already, as the cause's actor and at its time: the status cells, their history with each write's cause, the EVENT
     * rows, the version, the read-back, the items broadcast after commit, and the Status changes queued with the cause's
     * origin. An unchanged status writes nothing.
     */
    public BatchResult applyFlow(Cause cause, long projectId, List<StatusWrite> writes, List<HistoryEvent> events) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) throw new IllegalStateException("applyFlow needs the flow's transaction");
        Map<Long, String> causes = new HashMap<>();
        List<FieldEdit> edits = new ArrayList<>();
        for (StatusWrite w : writes) {
            causes.put(w.itemId(), w.cause());
            edits.add(new FieldEdit(w.itemId(), FieldAddress.Core.STATUS.address, w.status()));
        }
        Batch b = new Batch(List.of(), edits, List.of(), List.of(), List.of());
        Writer w = new Writer.Flow(cause, causes, List.copyOf(events));
        return tx.execute(status -> new BatchRun(deps, w, projectId, cause.at(), status).run(b));
    }

    /**
     * EVENT rows (O4) that go with no write of an item value, as the user at the time: 영향확인 cleared. In the caller's
     * transaction (IllegalStateException without one).
     */
    public void recordEvents(long userId, Instant at, List<HistoryEvent> events) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) throw new IllegalStateException("recordEvents needs a transaction");
        repo.insertHistory(UUID.randomUUID(), userId, at, events.stream()
                .map(e -> new HistoryRow(e.itemId(), "EVENT", e.kind().field(), e.oldValue(), e.newValue(), e.cause())).toList());
    }

    /** Live items of one list in sort order; {@code parentId == null} for a child type gives every child, grouped by parent. */
    public List<ItemDto> list(long projectId, ItemType type, Long parentId) {
        return repo.list(projectId, type, parentId, false);
    }

    /** Only the soft-deleted items (휴지통). */
    public List<ItemDto> listDeleted(long projectId, ItemType type, Long parentId) {
        return repo.list(projectId, type, parentId, true);
    }

    /** At most this many ids per {@link #labels} call. */
    public static final int MAX_LABELS = 500;

    /**
     * Code, name and status of the live items of the project among {@code ids} (ITEM_REF cells, link targets, a body's
     * chips); unknown, deleted and foreign ids are left out.
     */
    public List<ItemRef> labels(long projectId, List<Long> ids) {
        return labels(projectId, ids, null);
    }

    /** {@code at} not null: as the items stood then (an old version of a document names them so). */
    public List<ItemRef> labels(long projectId, List<Long> ids, java.time.Instant at) {
        if (ids.size() > MAX_LABELS) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "한 번에 " + MAX_LABELS + "개까지 조회할 수 있습니다.");
        }
        var unique = new java.util.LinkedHashSet<>(ids);
        return at == null ? repo.labels(projectId, unique) : repo.labelsAt(projectId, unique, at);
    }

    /**
     * Whether the user may edit the item: the check every batch makes on a cell (its type, current 업무 and creator).
     * False when there is no such item.
     */
    public boolean canEdit(UserPrincipal u, long itemId) {
        return repo.findRow(itemId).map(r -> deps.permissions().canEdit(u, r.type, r.bizId, r.createdBy)).orElse(false);
    }

    /**
     * Whether the user may change what the item says ({@link Permissions#canRewrite}), as its files need. False when there
     * is no such item.
     */
    public boolean canRewrite(UserPrincipal u, long itemId) {
        return repo.findRow(itemId).map(r -> deps.permissions().canRewrite(u, r.type, r.bizId, r.createdBy, r.ownerIds)
                && deps.permissions().canChangeSignedOff(u, r.type, r.bizId, r.status)).orElse(false);
    }

    /**
     * Whether {@code field} addresses a cell an item of the type in the 업무 has, as a batch edit would accept it: a core
     * field of the type, or a template field visible under that 업무.
     */
    public boolean hasCell(long projectId, ItemType type, Long bizId, String field) {
        FieldAddress a = FieldAddress.parse(field);
        if (a == null || !a.allowedFor(type)) return false;
        return !a.isField() || Cells.field(deps.templates().resolve(projectId, type, bizId), a.key()) != null;
    }

    /** The 업무 a create without one gets in a batch: the user's first active 업무 in the project, or null (GOAL keeps none). */
    public Long defaultBiz(UserPrincipal u, long projectId) {
        return repo.defaultBiz(u.id(), projectId);
    }

    /** Live or deleted; 404 when there is no such item. */
    public ItemDto get(long id) {
        return repo.get(id).orElseThrow(ItemService::notFound);
    }

    /** The project of the item, live or deleted; 404 when there is no such item. */
    public long projectOf(long id) {
        return repo.projectOf(id).orElseThrow(ItemService::notFound);
    }

    /** Those of {@code ids} that exist, live or deleted, in no particular order. */
    public List<ItemDto> get(Collection<Long> ids) {
        return repo.byIds(ids);
    }

    /** The live ones of {@code ids} (top-level items), in list order. */
    public List<ItemDto> live(Collection<Long> ids) {
        return repo.live(ids);
    }

    /** Live items of a top-level type in one 업무, in list order. */
    public List<ItemDto> inBiz(long projectId, ItemType type, long bizId) {
        return repo.inBiz(projectId, type, bizId);
    }

    /** The live children of each of {@code parentIds} in list order, by parent; a parent without any is left out. */
    public Map<Long, List<ItemDto>> children(Collection<Long> parentIds) {
        Map<Long, List<ItemDto>> out = new LinkedHashMap<>();
        for (ItemDto c : repo.children(parentIds)) out.computeIfAbsent(c.parentId(), k -> new ArrayList<>()).add(c);
        return out;
    }

    static ApiException notFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", BatchRun.NOT_FOUND);
    }
}
