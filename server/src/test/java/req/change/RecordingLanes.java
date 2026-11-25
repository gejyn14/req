package req.change;

import java.time.Clock;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;
import org.springframework.context.ApplicationContext;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** A reactor on the test database whose lanes keep the rows they took once their transaction commits. */
public final class RecordingLanes {

    /** One lane's handler; {@code inside} runs in the lane's transaction before the rows count as taken. */
    public static final class Recorder implements LaneHandler {
        final Lane lane;
        final List<Queued> taken = new CopyOnWriteArrayList<>();
        volatile Consumer<List<Queued>> inside = rows -> {};

        Recorder(Lane lane) {
            this.lane = lane;
        }

        @Override
        public Lane lane() {
            return lane;
        }

        @Override
        public void handle(List<Queued> rows) {
            inside.accept(rows);
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    taken.addAll(rows);
                }
            });
        }

        List<Queued> of(long projectId) {
            return taken.stream().filter(q -> q.projectId() == projectId).toList();
        }

        public List<Change> changesOf(long projectId) {
            return of(projectId).stream().flatMap(q -> q.changes().stream()).toList();
        }
    }

    final Recorder flow = new Recorder(Lane.FLOW);
    final Recorder impact = new Recorder(Lane.IMPACT);
    final Recorder notifies = new Recorder(Lane.NOTIFY);
    final ChangeReactor reactor;

    RecordingLanes(ChangeQueueRepository queue, ChangeLog changeLog, PlatformTransactionManager txManager, Clock clock, boolean background) {
        this(List.of(), queue, changeLog, txManager, clock, background);
    }

    private RecordingLanes(List<LaneHandler> real, ChangeQueueRepository queue, ChangeLog changeLog, PlatformTransactionManager txManager,
            Clock clock, boolean background) {
        Map<Lane, LaneHandler> handlers = new EnumMap<>(Lane.class);
        for (Recorder r : List.of(flow, impact, notifies)) handlers.put(r.lane, r);
        for (LaneHandler h : real) handlers.put(h.lane(), h);
        reactor = new ChangeReactor(List.copyOf(handlers.values()), queue, changeLog, txManager, clock, background);
    }

    /** Lanes on the context's database whose handlers are these real reactions, one per lane; the other lanes record. */
    public static RecordingLanes with(ApplicationContext ctx, LaneHandler... real) {
        return new RecordingLanes(List.of(real), ctx.getBean(ChangeQueueRepository.class), ctx.getBean(ChangeLog.class),
                ctx.getBean(PlatformTransactionManager.class), ctx.getBean(Clock.class), false);
    }

    /** Runs every lane until none has a due row, the whole database's queue. */
    public void drainNow() {
        reactor.drainNow();
    }

    /** What NOTIFY took. */
    public Recorder notifies() {
        return notifies;
    }

    /** What each lane took for the project. */
    Map<Lane, List<Change>> changesOf(long projectId) {
        return Map.of(Lane.FLOW, flow.changesOf(projectId), Lane.IMPACT, impact.changesOf(projectId), Lane.NOTIFY, notifies.changesOf(projectId));
    }
}
