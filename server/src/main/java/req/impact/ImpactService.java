package req.impact;

import java.time.Clock;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.impact.ImpactChangedEvent.ItemCount;
import req.impact.ImpactRepository.Cleared;
import req.impact.ImpactRepository.Owned;
import req.impact.ImpactRepository.OwnerSource;
import req.impact.ImpactRepository.Target;
import req.inbox.Inbox;
import req.inbox.NoteKind;
import req.item.HistoryEvent;
import req.item.ItemService;
import req.meta.ItemType;
import req.project.Permissions;

/** An item's 영향확인 flags as people see and clear them; the IMPACT lane ({@link ImpactReactor}) raises them. */
@Service
public class ImpactService {

    private final ImpactRepository repo;
    private final ItemService items;
    private final Permissions permissions;
    private final Inbox inbox;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final TransactionTemplate tx;

    public ImpactService(ImpactRepository repo, ItemService items, Permissions permissions, Inbox inbox, ApplicationEventPublisher events,
            Clock clock, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.items = items;
        this.permissions = permissions;
        this.inbox = inbox;
        this.events = events;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    /** Open flags per live item of one list, for ListPayload (items without any left out). */
    public Map<Long, Integer> counts(long projectId, ItemType type, Long parentId) {
        return repo.counts(projectId, type, parentId);
    }

    /** The item's open flags, for a store of one item. */
    public int count(long itemId) {
        return repo.count(itemId);
    }

    /** The open flags of each of the items, the newest first, by item; an item without any is left out. */
    public Map<Long, List<ImpactView.Reason>> reasons(Collection<Long> itemIds) {
        return repo.reasons(itemIds);
    }

    /** The drawer's reasons and whether the user may clear them; none for an item that does not exist. */
    public ImpactView view(UserPrincipal u, long itemId) {
        return repo.target(itemId).map(t -> new ImpactView(withSame(u, t.projectId(), repo.reasons(itemId)), canAck(u, t)))
                .orElse(new ImpactView(List.of(), false));
    }

    /** Each reason with the viewer's open rows of its kind. */
    private List<ImpactView.Reason> withSame(UserPrincipal u, long projectId, List<ImpactView.Reason> reasons) {
        Map<String, ImpactView.Same> same = repo.same(u.id(), projectId, reasons.stream().map(ImpactView.Reason::kind).filter(k -> k != null).distinct().toList());
        return reasons.stream().map(r -> r.kind() == null ? r : r.with(same.get(r.kind()))).toList();
    }

    /**
     * 확인: deletes every open flag of the item and the summaries no flag keeps after that, writes the EVENT row that says
     * which (O4), recounts the owner's IMPACT notes of those sources, and tells the item's lists its count is 0 after commit. 403 for a user who may not
     * ({@link Permissions#canClearImpact}), 404 for no item.
     */
    public ImpactView acknowledge(UserPrincipal u, long itemId) {
        tx.executeWithoutResult(s -> {
            Target t = repo.target(itemId).orElseThrow(ImpactService::notFound);
            if (!canAck(u, t)) throw Permissions.forbidden();
            List<Cleared> sources = repo.clear(itemId);
            if (sources.isEmpty()) return;
            repo.dropUnkept(sources.stream().map(Cleared::sourceId).toList());
            List<String> codes = sources.stream().map(Cleared::code).toList();
            items.recordEvents(u.id(), clock.instant(), List.of(new HistoryEvent(itemId, HistoryEvent.Kind.IMPACT, Map.of("sources", codes), null, null)));
            if (t.ownerId() != null) {
                recount(t.ownerId(), t.projectId(), sources.stream().map(Cleared::sourceId).toList());
                inbox.done(t.projectId(), NoteKind.IMPACT_REMINDER, Map.of(t.ownerId(), java.util.Set.of(itemId)));
            }
            ItemCount none = new ItemCount(itemId, t.type(), t.parentId(), 0);
            ImpactReactor.publishAfterCommit(events, new ImpactChangedEvent(t.projectId(), List.of(none)));
        });
        return view(u, itemId);
    }

    /** What a group's 확인 did: the flags it cleared. */
    public record SourceAck(int cleared) {}

    /**
     * The bell's 확인 for one source (O7): of the live items the caller owns that the source flagged, clears that source's
     * flag on each the caller may clear ({@link Permissions#canClearImpact}, as {@link #acknowledge} asks), with an EVENT
     * row per item; other sources' flags stay. The caller's IMPACT note of the source is recounted, read at 0. 404 for no
     * source.
     */
    public SourceAck acknowledgeSource(UserPrincipal u, long sourceId) {
        return tx.execute(s -> {
            Target source = repo.target(sourceId).orElseThrow(ImpactService::notFound);
            List<Long> clearable = repo.flaggedOwned(sourceId, u.id()).stream().filter(o -> canAck(u, o.target())).map(Owned::itemId).toList();
            return new SourceAck(clear(u, source.projectId(), sourceId, clearable));
        });
    }

    /** Clears the source's flags on the items, with an EVENT row per item, and recounts the caller's note of the source. */
    private int clear(UserPrincipal u, long projectId, long sourceId, List<Long> itemIds) {
        List<Long> cleared = repo.clearSource(sourceId, itemIds);
        recount(u.id(), projectId, List.of(sourceId));
        if (cleared.isEmpty()) return 0;
        repo.dropUnkept(List.of(sourceId));
        Map<String, Object> what = Map.of("sources", List.of(repo.code(sourceId)));
        items.recordEvents(u.id(), clock.instant(), cleared.stream().map(id -> new HistoryEvent(id, HistoryEvent.Kind.IMPACT, what, null, null)).toList());
        List<ImpactChangedEvent.ItemCount> left = repo.counts(cleared);
        // the 담당's reminder of an item with no flag left has nothing to wait on
        java.util.Set<Long> unflagged = new java.util.TreeSet<>();
        for (ImpactChangedEvent.ItemCount c : left) if (c.count() == 0) unflagged.add(c.itemId());
        if (!unflagged.isEmpty()) inbox.done(projectId, NoteKind.IMPACT_REMINDER, Map.of(u.id(), unflagged));
        ImpactReactor.publishAfterCommit(events, new ImpactChangedEvent(projectId, left));
        return cleared.size();
    }

    /** The most codes {@link #sameKind} names. */
    static final int SAME_CODES = 10;

    /** What "같은 내용 모두 확인" would clear: how many changes, how many items, and the first items' codes. */
    public record SameRows(int rows, int items, List<String> codes) {}

    /** Asked before "같은 내용 모두 확인" clears: the caller's open rows of the kind it may clear. 404 for no item. */
    public SameRows sameKind(UserPrincipal u, long itemId, String kind) {
        long projectId = repo.target(itemId).orElseThrow(ImpactService::notFound).projectId();
        List<ImpactRepository.OfKind> rows = clearableOfKind(u, projectId, kind);
        Map<Long, String> byItem = new LinkedHashMap<>();
        for (ImpactRepository.OfKind r : rows) byItem.putIfAbsent(r.owned().itemId(), r.code());
        return new SameRows((int) rows.stream().mapToLong(ImpactRepository.OfKind::sourceId).distinct().count(), byItem.size(),
                byItem.values().stream().limit(SAME_CODES).toList());
    }

    /**
     * "같은 내용 모두 확인": the caller's open rows of the kind on their own items in the project of {@code itemId}, each
     * as its group's 확인 clears it ({@link #acknowledgeSource}) but only the rows of that kind, in one transaction; how
     * many flags were cleared. 404 for no item.
     */
    public SourceAck acknowledgeKind(UserPrincipal u, long itemId, String kind) {
        return tx.execute(s -> {
            long projectId = repo.target(itemId).orElseThrow(ImpactService::notFound).projectId();
            Map<Long, List<Long>> bySource = new TreeMap<>();
            for (ImpactRepository.OfKind r : clearableOfKind(u, projectId, kind)) bySource.computeIfAbsent(r.sourceId(), k -> new ArrayList<>()).add(r.owned().itemId());
            int cleared = 0;
            for (Map.Entry<Long, List<Long>> e : bySource.entrySet()) cleared += clear(u, projectId, e.getKey(), e.getValue());
            return new SourceAck(cleared);
        });
    }

    private List<ImpactRepository.OfKind> clearableOfKind(UserPrincipal u, long projectId, String kind) {
        return repo.ofKind(u.id(), projectId, kind).stream().filter(r -> canAck(u, r.owned().target())).toList();
    }

    /** The owner's unread IMPACT notes of these sources take the owner's open flags from each now. */
    private void recount(long ownerId, long projectId, List<Long> sourceIds) {
        Map<OwnerSource, ImpactRepository.Open> open = repo.openOwned(sourceIds, List.of(ownerId));
        Map<Long, Integer> bySource = new HashMap<>();
        for (long id : sourceIds) {
            ImpactRepository.Open o = open.get(new OwnerSource(ownerId, id));
            bySource.put(id, o == null ? 0 : o.count());
        }
        inbox.recountImpact(ownerId, projectId, bySource);
    }

    private boolean canAck(UserPrincipal u, Target t) {
        return permissions.canClearImpact(u, t.type(), t.bizId(), t.createdBy(), t.ownerId());
    }

    static ApiException notFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "항목을 찾을 수 없습니다.");
    }
}
