package req.impact;

import java.time.Clock;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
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
     * 확인: deletes every open flag of the item, writes the EVENT row that says which (O4), recounts the owner's IMPACT
     * notes of those sources, and tells the item's lists its count is 0 after commit. 403 for a user who may not
     * ({@link Permissions#canClearImpact}), 404 for no item.
     */
    public ImpactView acknowledge(UserPrincipal u, long itemId) {
        tx.executeWithoutResult(s -> {
            Target t = repo.target(itemId).orElseThrow(ImpactService::notFound);
            if (!canAck(u, t)) throw Permissions.forbidden();
            List<Cleared> sources = repo.clear(itemId);
            if (sources.isEmpty()) return;
            List<String> codes = sources.stream().map(Cleared::code).toList();
            items.recordEvents(u.id(), clock.instant(), List.of(new HistoryEvent(itemId, HistoryEvent.Kind.IMPACT, Map.of("sources", codes), null, null)));
            if (t.ownerId() != null) recount(t.ownerId(), t.projectId(), sources.stream().map(Cleared::sourceId).toList());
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
            List<Long> cleared = repo.clearSource(sourceId, clearable);
            recount(u.id(), source.projectId(), List.of(sourceId));
            if (cleared.isEmpty()) return new SourceAck(0);
            Map<String, Object> what = Map.of("sources", List.of(repo.code(sourceId)));
            items.recordEvents(u.id(), clock.instant(), cleared.stream().map(id -> new HistoryEvent(id, HistoryEvent.Kind.IMPACT, what, null, null)).toList());
            ImpactReactor.publishAfterCommit(events, new ImpactChangedEvent(source.projectId(), repo.counts(cleared)));
            return new SourceAck(cleared.size());
        });
    }

    /**
     * "같은 내용 모두 확인": every open row of the kind on the caller's own items in the project of {@code itemId}, each
     * source's as its group's 확인 clears it ({@link #acknowledgeSource}), in one transaction; how many flags were cleared.
     * 404 for no item.
     */
    public SourceAck acknowledgeKind(UserPrincipal u, long itemId, String kind) {
        return tx.execute(s -> {
            long projectId = repo.target(itemId).orElseThrow(ImpactService::notFound).projectId();
            int cleared = 0;
            for (long source : repo.sourcesOfKind(u.id(), projectId, kind)) cleared += acknowledgeSource(u, source).cleared();
            return new SourceAck(cleared);
        });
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
