package req.inbox;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.inbox.InboxRepository.Due;

/**
 * 다시 알림: every morning at 09:00 Seoul time, each 확인요청 a recipient has not answered and each 영향확인 an item's 담당 has
 * not confirmed for the project's days ({@code project.remind_days}, 3 by default, 0 for none) is told once in the bell
 * ("확인요청 3일째"), and again every that many days while it waits. A reminder is one unread row per (user, item): a
 * newer one replaces it, so a person who skips the bell finds one line, not a stack.
 *
 * <p>Safe to run twice and on several app nodes. A run is one transaction that first takes a Postgres advisory lock
 * (a node that does not get it does nothing), and a person reminded in the last N days is not reminded again, so a second
 * run the same day writes nothing. A reminder whose wait is over (answered, confirmed, cancelled) is read first.
 * Never to the person who asked or whose change raised the flag: {@link Inbox#write} drops a note to its own actor.
 */
@Service
public class Reminders {

    static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");
    private static final Logger log = LoggerFactory.getLogger(Reminders.class);

    private final InboxRepository repo;
    private final Inbox inbox;
    private final Clock clock;
    private final TransactionTemplate tx;

    public Reminders(InboxRepository repo, Inbox inbox, Clock clock, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.inbox = inbox;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    @Scheduled(cron = "${req.reminders.cron:0 0 9 * * *}", zone = "Asia/Seoul")
    void daily() {
        try {
            int n = run();
            if (n > 0) log.info("Sent {} reminders of 확인요청 and 영향확인 waiting", n);
        } catch (RuntimeException e) {
            log.error("다시 알림 failed; the next run tries again", e);
        }
    }

    /** One run; how many reminders it wrote. */
    public int run() {
        Integer sent = tx.execute(status -> {
            if (!repo.tryRemindersLock()) return 0;
            inbox.settleReminders();
            Instant now = clock.instant();
            LocalDate today = LocalDate.ofInstant(now, SEOUL);
            List<Note> notes = new ArrayList<>();
            for (Due d : repo.dueConfirms(today)) notes.add(note(NoteKind.CONFIRM_REMINDER, d, now));
            for (Due d : repo.dueImpacts(today)) notes.add(note(NoteKind.IMPACT_REMINDER, d, now));
            inbox.write(notes);
            return notes.size();
        });
        return sent == null ? 0 : sent;
    }

    private static Note note(NoteKind kind, Due d, Instant at) {
        return new Note(d.userId(), d.projectId(), kind, d.itemId(), d.actorId(), d.days(), at, Map.of());
    }
}
