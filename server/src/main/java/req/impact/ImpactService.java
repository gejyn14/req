package req.impact;

import java.time.Clock;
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
import req.impact.ImpactRepository.Target;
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
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final TransactionTemplate tx;

    public ImpactService(ImpactRepository repo, ItemService items, Permissions permissions, ApplicationEventPublisher events, Clock clock,
            PlatformTransactionManager txManager) {
        this.repo = repo;
        this.items = items;
        this.permissions = permissions;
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

    /** The drawer's reasons and whether the user may clear them; none for an item that does not exist. */
    public ImpactView view(UserPrincipal u, long itemId) {
        return repo.target(itemId).map(t -> new ImpactView(repo.reasons(itemId), canAck(u, t))).orElse(new ImpactView(List.of(), false));
    }

    /**
     * 확인: deletes every open flag of the item, writes the EVENT row that says which (O4), and tells the item's lists its
     * count is 0 after commit. 403 for a user who may not ({@link Permissions#canClearImpact}), 404 for no item.
     */
    public ImpactView acknowledge(UserPrincipal u, long itemId) {
        tx.executeWithoutResult(s -> {
            Target t = repo.target(itemId).orElseThrow(ImpactService::notFound);
            if (!canAck(u, t)) throw Permissions.forbidden();
            List<String> sources = repo.clear(itemId);
            if (sources.isEmpty()) return;
            HistoryEvent cleared = new HistoryEvent(itemId, HistoryEvent.Kind.IMPACT, Map.of("sources", sources), null, null);
            items.recordEvents(u.id(), clock.instant(), List.of(cleared));
            ItemCount none = new ItemCount(itemId, t.type(), t.parentId(), 0);
            ImpactReactor.publishAfterCommit(events, new ImpactChangedEvent(t.projectId(), List.of(none)));
        });
        return view(u, itemId);
    }

    private boolean canAck(UserPrincipal u, Target t) {
        return permissions.canClearImpact(u, t.type(), t.bizId(), t.createdBy(), t.ownerId());
    }

    static ApiException notFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "항목을 찾을 수 없습니다.");
    }
}
