package req.change;

import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.locks.LockSupport;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.SmartLifecycle;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Drains the change queue: one virtual thread per lane takes up to {@value #MAX_ROWS} due rows at a time and hands them
 * to the lane's {@link LaneHandler} in one transaction, so the reaction and the rows' delete commit or roll back
 * together. A lane runs when a commit queued rows for it, every {@link #POLL}, and once at startup.
 *
 * <p>A pass that fails is run again row by row: a row that fails on its own counts an attempt and comes due again
 * 2^attempts seconds later, and after {@value #MAX_ATTEMPTS} attempts it is parked ({@code not_before = 'infinity'}, an
 * ERROR in the log; setting {@code not_before = now()} replays it). Waiting more than {@link #LOCK_WAIT} for a lock (an
 * import can hold item rows for minutes) postpones the rows by {@link #POSTPONE} without counting an attempt.
 *
 * <p>With {@code req.changes.background=false} no thread runs; {@link #drainNow} drains on the calling thread.
 */
@Component
public class ChangeReactor implements SmartLifecycle {

    static final int MAX_ROWS = 50;
    static final int MAX_ATTEMPTS = 5;
    static final Duration POLL = Duration.ofSeconds(5);
    static final Duration LOCK_WAIT = Duration.ofMillis(200);
    static final Duration POSTPONE = Duration.ofSeconds(2);
    private static final int MAX_ERROR = 4_000;
    private static final Logger log = LoggerFactory.getLogger(ChangeReactor.class);

    private final Map<Lane, LaneHandler> handlers = new EnumMap<>(Lane.class);
    private final ChangeQueueRepository repo;
    private final ChangeLog changes;
    private final TransactionTemplate tx;
    private final Clock clock;
    private final boolean background;
    private final Map<Lane, Thread> threads = new EnumMap<>(Lane.class);
    /**
     * A commit queued rows for the lane since its pass began. The park permit alone is not enough: a lane's own pass
     * wakes it from its after-commit hook, and later after-commit work that blocks on that thread (a broadcast) can
     * consume the permit before the lane parks.
     */
    private final Map<Lane, AtomicBoolean> due = new EnumMap<>(Lane.class);
    private volatile boolean running;

    ChangeReactor(List<LaneHandler> handlers, ChangeQueueRepository repo, ChangeLog changes, PlatformTransactionManager txManager,
            Clock clock, @Value("${req.changes.background:true}") boolean background) {
        for (LaneHandler h : handlers) {
            if (this.handlers.put(h.lane(), h) != null) throw new IllegalStateException("two handlers for lane " + h.lane());
        }
        for (Lane l : Lane.values()) if (!this.handlers.containsKey(l)) throw new IllegalStateException("no handler for lane " + l);
        for (Lane l : Lane.values()) due.put(l, new AtomicBoolean());
        this.repo = repo;
        this.changes = changes;
        this.tx = new TransactionTemplate(txManager);
        this.clock = clock;
        this.background = background;
    }

    @Override
    public synchronized void start() {
        if (running) return;
        running = true;
        if (!background) return;
        for (Lane l : Lane.values()) threads.put(l, Thread.ofVirtual().name("change-" + l.name().toLowerCase()).unstarted(() -> loop(l)));
        changes.attach(this); // before the first pass, so no commit falls between that pass and the first wake
        threads.values().forEach(Thread::start);
    }

    @Override
    public synchronized void stop() {
        if (!running) return;
        running = false;
        changes.detach(this);
        threads.values().forEach(LockSupport::unpark);
        for (Thread t : threads.values()) {
            try {
                t.join(POLL.toMillis());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
        threads.clear();
    }

    @Override
    public boolean isRunning() {
        return running;
    }

    /** After a commit that queued rows for the lanes: lets their threads run now. Never blocks. */
    void wake(Set<Lane> lanes) {
        for (Lane l : lanes) {
            Thread t = threads.get(l);
            if (t == null) continue;
            due.get(l).set(true);
            LockSupport.unpark(t);
        }
    }

    /** Runs every lane on the calling thread until none has a due row. */
    public void drainNow() {
        int taken;
        do {
            taken = 0;
            for (Lane l : Lane.values()) {
                for (int n; (n = pass(l)) > 0; ) taken += n;
            }
        } while (taken > 0);
    }

    private void loop(Lane lane) {
        AtomicBoolean woken = due.get(lane);
        while (running) {
            woken.set(false);
            int taken = 0;
            try {
                taken = pass(lane);
            } catch (Throwable e) { // the lane's thread must outlive anything a pass throws
                log.warn("Lane {} could not drain the change queue", lane, e);
            }
            // A short pass took every due row, unless a commit queued more since it began. A wake after this check leaves
            // a permit that nothing between here and the park can consume, so the park returns at once.
            if (taken < MAX_ROWS && running && !woken.get()) LockSupport.parkNanos(POLL.toNanos());
        }
    }

    /** One pass over the lane's due rows; how many it took. Throws only when it could not take any. */
    private int pass(Lane lane) {
        List<ChangeQueueRepository.Taken> taken = new ArrayList<>();
        try {
            tx.executeWithoutResult(status -> {
                repo.lockTimeout(LOCK_WAIT);
                taken.addAll(repo.take(lane, MAX_ROWS, clock.instant()));
                if (!taken.isEmpty()) handlers.get(lane).handle(taken.stream().map(repo::queued).toList());
            });
        } catch (RuntimeException e) {
            if (taken.isEmpty()) throw e;
            if (lockTimedOut(e)) {
                repo.postpone(taken.stream().map(ChangeQueueRepository.Taken::id).toList(), clock.instant().plus(POSTPONE));
            } else {
                for (ChangeQueueRepository.Taken t : taken) alone(lane, t.id());
            }
        }
        return taken.size();
    }

    /** One row in a transaction of its own, after a pass that held it failed. */
    private void alone(Lane lane, long id) {
        try {
            tx.executeWithoutResult(status -> {
                repo.lockTimeout(LOCK_WAIT);
                List<ChangeQueueRepository.Taken> row = repo.take(id);
                if (!row.isEmpty()) handlers.get(lane).handle(List.of(repo.queued(row.getFirst())));
            });
        } catch (RuntimeException e) {
            if (lockTimedOut(e)) {
                repo.postpone(List.of(id), clock.instant().plus(POSTPONE));
            } else if (repo.failed(id, error(e), clock.instant(), MAX_ATTEMPTS)) {
                log.error("Lane {} parked change_queue row {} after {} attempts", lane, id, MAX_ATTEMPTS, e);
            } else {
                log.warn("Lane {} failed on change_queue row {}", lane, id, e);
            }
        }
    }

    private static String error(Throwable e) {
        String s = e.toString();
        return s.length() > MAX_ERROR ? s.substring(0, MAX_ERROR) : s;
    }

    /** PostgreSQL's lock_not_available (55P03): a lock wait ran past {@code lock_timeout}. */
    private static boolean lockTimedOut(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause() == t ? null : t.getCause()) {
            if (t instanceof SQLException sql && "55P03".equals(sql.getSQLState())) return true;
        }
        return false;
    }
}
