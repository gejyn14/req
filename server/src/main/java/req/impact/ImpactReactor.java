package req.impact;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import req.change.Change;
import req.change.Lane;
import req.change.LaneHandler;
import req.change.Queued;
import req.impact.ImpactRepository.Flagged;
import req.impact.ImpactRepository.Source;

/**
 * The IMPACT lane: 영향확인 flags (P4, P4a, O3, O7). A content change or delete of an item is a change of its source, the
 * item or a child's parent; the newest change of each source in the pass flags what it reaches within {@code hops}
 * ({@link ImpactRepository#propagate}). One hop by default: at two, a 신규 hub 테이블 flagged 9,634 items of U1's 50,050
 * (docs/perf/phase2.md). Only USER changes come here (Lanes), so an import flags nothing.
 *
 * <p>The flags each pass writes, per source with the flagged items' owners, are {@link Flagged} rows: what U5's IMPACT
 * notifications are made from.
 */
@Component
class ImpactReactor implements LaneHandler {

    /** Sources per statement; a pass with more runs several statements in its one transaction. */
    static final int MAX_SOURCES = 200;

    private final ImpactRepository repo;
    private final ApplicationEventPublisher events;
    private final int hops;

    ImpactReactor(ImpactRepository repo, ApplicationEventPublisher events, @Value("${req.impact.hops:1}") int hops) {
        this.repo = repo;
        this.events = events;
        this.hops = hops;
    }

    @Override
    public Lane lane() {
        return Lane.IMPACT;
    }

    @Override
    public void handle(List<Queued> rows) {
        Map<Long, Map<Long, Source>> byProject = new TreeMap<>();
        for (Queued q : rows) {
            for (Change c : q.changes()) {
                Long source = switch (c) {
                    case Change.Content x -> x.parentId() == null ? x.itemId() : x.parentId();
                    case Change.Deleted x -> x.parentId() == null ? x.itemId() : x.parentId();
                    default -> null;
                };
                if (source == null) continue;
                Source s = new Source(source, q.cause().actorId(), q.cause().at());
                byProject.computeIfAbsent(q.projectId(), k -> new LinkedHashMap<>()).merge(source, s, (a, b) -> b.at().isAfter(a.at()) ? b : a);
            }
        }
        byProject.forEach((projectId, sources) -> {
            List<Source> all = new ArrayList<>(sources.values());
            Set<Long> flagged = new LinkedHashSet<>();
            for (int i = 0; i < all.size(); i += MAX_SOURCES) {
                for (Flagged f : repo.propagate(projectId, all.subList(i, Math.min(all.size(), i + MAX_SOURCES)), hops)) flagged.add(f.itemId());
            }
            if (flagged.isEmpty()) return;
            ImpactChangedEvent e = new ImpactChangedEvent(projectId, repo.counts(flagged));
            publishAfterCommit(events, e);
        });
    }

    static void publishAfterCommit(ApplicationEventPublisher events, Object e) {
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                events.publishEvent(e);
            }
        });
    }
}
