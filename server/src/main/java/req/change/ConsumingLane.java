package req.change;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** A lane whose reaction does not exist yet: it takes the rows and keeps the latest {@value #KEPT} it committed. */
public final class ConsumingLane implements LaneHandler {

    static final int KEPT = 1_000;

    private final Lane lane;
    private final Deque<Queued> kept = new ArrayDeque<>();
    private final AtomicLong taken = new AtomicLong();

    ConsumingLane(Lane lane) {
        this.lane = lane;
    }

    @Override
    public Lane lane() {
        return lane;
    }

    @Override
    public void handle(List<Queued> rows) {
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                taken.addAndGet(rows.size());
                synchronized (kept) {
                    for (Queued q : rows) {
                        if (kept.size() == KEPT) kept.removeFirst();
                        kept.addLast(q);
                    }
                }
            }
        });
    }

    /** The rows taken since startup. */
    public long taken() {
        return taken.get();
    }

    /** The latest rows taken, oldest first. */
    public List<Queued> recent() {
        synchronized (kept) {
            return List.copyOf(kept);
        }
    }
}
