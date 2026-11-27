package req.status;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.transaction.support.TransactionTemplate;
import req.baseline.BaselineCreatedEvent;
import tools.jackson.databind.json.JsonMapper;

/**
 * Keeps every project's 현황 numbers ({@link StatusNumbers}): once a Seoul day, and at the moment each 기준선 is taken.
 * History cannot be made later, so the record runs from the first day.
 *
 * <p>A day's record is the first reading of that day: the run at 00:05 (Asia/Seoul), or the first start after it when
 * the server was down then. A run finds what is already kept and adds only what is missing, and the table takes one
 * record a project a day, so a restart, a retry or two runs at once leave the same records. The numbers are read in one
 * REPEATABLE READ snapshot, which no writer waits for, and written in a statement of their own.
 */
@Service
public class StatusRecorder {

    private static final Logger log = LoggerFactory.getLogger(StatusRecorder.class);
    private static final String CRON = "${req.status.record-cron:0 5 0 * * *}";

    private final StatusService status;
    private final StatusRepository repo;
    private final JsonMapper json;
    private final Clock clock;
    private final TransactionTemplate snapshot;
    /** A 기준선's record in a savepoint of the 기준선's transaction, so a failure there leaves the 기준선 to commit. */
    private final TransactionTemplate savepoint;
    /** False when the cron is "-" (the tests): no night's run, and none at start either. */
    private final boolean scheduled;

    StatusRecorder(StatusService status, StatusRepository repo, JsonMapper json, Clock clock, PlatformTransactionManager tx,
            @Value(CRON) String cron) {
        this.status = status;
        this.repo = repo;
        this.json = json;
        this.clock = clock;
        this.snapshot = new TransactionTemplate(tx);
        snapshot.setReadOnly(true);
        snapshot.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
        this.savepoint = new TransactionTemplate(tx);
        savepoint.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
        this.scheduled = !"-".equals(cron);
    }

    @Scheduled(cron = CRON, zone = "Asia/Seoul")
    void nightly() {
        recordDue();
    }

    /** A start after a night the server missed takes that day's record now, beside the start rather than before it. */
    @EventListener(ApplicationReadyEvent.class)
    void onStart() {
        if (scheduled) Thread.ofVirtual().name("status-record").start(this::recordDue);
    }

    /** Today's record of each project that has none yet; how many it wrote. A project that fails is logged and left for the next run. */
    public int recordDue() {
        LocalDate today = LocalDate.ofInstant(clock.instant(), SeoulWeek.SEOUL);
        int written = 0;
        for (long projectId : repo.projectsWithoutNight(today)) {
            try {
                if (record(projectId, today)) written++;
            } catch (RuntimeException e) {
                log.error("현황 record of project {} for {} not kept; the next run tries again", projectId, today, e);
            }
        }
        return written;
    }

    private boolean record(long projectId, LocalDate day) {
        long t0 = System.nanoTime();
        Instant at = clock.instant();
        StatusNumbers numbers = snapshot.execute(s -> status.numbers(projectId, Set.of()));
        String kept = json.writeValueAsString(numbers);
        boolean written = repo.insertNight(projectId, day, at, kept);
        log.info("현황 record of project {} for {}: {} in {} ms, {} bytes", projectId, day, written ? "kept" : "already there",
                (System.nanoTime() - t0) / 1_000_000, kept.length());
        return written;
    }

    /**
     * In the 기준선's transaction, so its numbers are those of the copy it took: only its 업무's, when it keeps some. A
     * record that fails is logged and the 기준선 is taken without it: the 기준선 is what the user asked for.
     */
    @TransactionalEventListener(phase = TransactionPhase.BEFORE_COMMIT)
    void onBaseline(BaselineCreatedEvent e) {
        try {
            savepoint.executeWithoutResult(s -> {
                StatusNumbers numbers = status.numbers(e.projectId(), e.bizIds() == null ? Set.of() : Set.copyOf(e.bizIds()));
                repo.insertBaseline(e.projectId(), e.baselineId(), LocalDate.ofInstant(e.at(), SeoulWeek.SEOUL), e.at(),
                        json.writeValueAsString(numbers));
            });
        } catch (RuntimeException x) {
            log.error("현황 record of 기준선 {} of project {} not kept; the 기준선 is taken without it", e.baselineId(), e.projectId(), x);
        }
    }
}
