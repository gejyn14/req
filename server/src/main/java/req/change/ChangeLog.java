package req.change;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * Where writers report what they committed. {@link #append} routes each change with {@link Lanes}, writes the lanes'
 * rows in the writer's own transaction, and wakes those lanes once it commits.
 */
@Component
public class ChangeLog {

    /** Changes per queue row: a 10,000-cell batch becomes at most 20 rows per lane. */
    static final int ROW_CHANGES = 500;

    private final ChangeQueueRepository repo;
    private final List<ChangeReactor> reactors = new CopyOnWriteArrayList<>();

    ChangeLog(ChangeQueueRepository repo) {
        this.repo = repo;
    }

    /**
     * In the caller's transaction (IllegalStateException without one): one row per lane per {@value #ROW_CHANGES}
     * changes in one statement, nothing when no lane reacts. Deterministic: a retried try writes the same rows again, and
     * a rolled-back try none.
     */
    public void append(long projectId, Cause cause, List<? extends Change> changes) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) throw new IllegalStateException("append needs the change's transaction");
        Map<Lane, List<Change>> byLane = new EnumMap<>(Lane.class);
        for (Change c : changes) {
            for (Lane l : Lanes.of(c, cause.origin())) byLane.computeIfAbsent(l, k -> new ArrayList<>()).add(c);
        }
        if (byLane.isEmpty()) return;
        List<ChangeQueueRepository.Row> rows = new ArrayList<>();
        byLane.forEach((lane, all) -> {
            for (int i = 0; i < all.size(); i += ROW_CHANGES) {
                rows.add(new ChangeQueueRepository.Row(lane, all.subList(i, Math.min(i + ROW_CHANGES, all.size()))));
            }
        });
        repo.insert(projectId, cause, cause.at(), rows);
        Set<Lane> lanes = EnumSet.copyOf(byLane.keySet());
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                for (ChangeReactor r : reactors) r.wake(lanes);
            }
        });
    }

    /** A running reactor hears of every commit that queued rows. */
    void attach(ChangeReactor r) {
        reactors.add(r);
    }

    void detach(ChangeReactor r) {
        reactors.remove(r);
    }
}
