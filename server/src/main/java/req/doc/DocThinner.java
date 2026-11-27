package req.doc;

import java.time.Clock;
import java.time.DayOfWeek;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.doc.DocRepository.VersionTime;

/**
 * Thins 버전 기록 out, nightly and off the request path. A version stays when it is the newest, at most 7 days old, one a
 * restore came from in the last 7 days, the last of its day and at most 90 days old, or the last of its week (days and
 * ISO weeks in Asia/Seoul, a version's time being what 버전 기록 shows). "The last of its day" is over every version of
 * that day, so a version one run drops any later run drops too: running nightly or once over a long history leaves the
 * same versions.
 *
 * <p>It deletes snapshots only, never the newest and never the update log, so the stored state that a join, a
 * compaction or a room's load reads is never touched. Nor one a 기준선 keeps (baseline_doc.snapshot_id), whatever its
 * age. Documents go {@value #PAGE} at a time, each page in its own short transaction.
 */
@Service
public class DocThinner {

    private static final Logger log = LoggerFactory.getLogger(DocThinner.class);
    static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");
    static final Duration EVERY = Duration.ofDays(7);
    static final Duration DAILY = Duration.ofDays(90);
    static final Duration RESTORED = Duration.ofDays(7);
    static final int PAGE = 50;

    /** What a run let go: the documents it thinned, the versions, and their stored bytes (state and state vector). */
    public record Thinned(int documents, int versions, long bytes) {
        Thinned plus(Thinned o) {
            return new Thinned(documents + o.documents, versions + o.versions, bytes + o.bytes);
        }
    }

    private final DocRepository repo;
    private final Clock clock;
    private final TransactionTemplate tx;

    DocThinner(DocRepository repo, Clock clock, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    @Scheduled(cron = "${req.doc.thin-cron:0 20 3 * * *}", zone = "Asia/Seoul")
    void nightly() {
        long started = System.nanoTime();
        Thinned t = thinAll(clock.instant());
        log.info("버전 기록 thinned: {} versions of {} documents, {} bytes, in {} ms", t.versions(), t.documents(), t.bytes(),
                (System.nanoTime() - started) / 1_000_000);
    }

    /** Every document, in item id order. */
    Thinned thinAll(Instant now) {
        Thinned total = new Thinned(0, 0, 0);
        long after = 0;
        while (true) {
            List<Long> page = repo.documentsAfter(after, PAGE);
            if (page.isEmpty()) return total;
            try {
                total = total.plus(thin(page, now));
            } catch (DataIntegrityViolationException e) {
                // a 기준선 taken meanwhile kept one of the page's versions: the page waits for the next run
                log.warn("버전 기록 of documents {} to {} left for the next run: {}", page.getFirst(), page.getLast(), e.getMessage());
            }
            after = page.getLast();
        }
    }

    /** Those documents, in one transaction. A version a restore came from since it was read is not deleted. */
    public Thinned thin(Collection<Long> itemIds, Instant now) {
        return tx.execute(s -> {
            List<Long> doomed = new ArrayList<>();
            int documents = 0;
            for (List<VersionTime> versions : repo.versionTimes(itemIds).values()) {
                Set<Long> keep = keep(versions, now);
                if (keep.size() == versions.size()) continue;
                documents++;
                for (VersionTime v : versions) if (!keep.contains(v.id())) doomed.add(v.id());
            }
            if (doomed.isEmpty()) return new Thinned(0, 0, 0);
            DocRepository.Deleted d = repo.deleteVersions(doomed, now.minus(RESTORED));
            return new Thinned(documents, d.count(), d.bytes());
        });
    }

    /** The ids of one document's versions that stay. */
    static Set<Long> keep(List<VersionTime> versions, Instant now) {
        Map<LocalDate, VersionTime> lastOfDay = new HashMap<>();
        Map<LocalDate, VersionTime> lastOfWeek = new HashMap<>();
        VersionTime newest = null;
        for (VersionTime v : versions) {
            LocalDate day = v.at().atZone(SEOUL).toLocalDate();
            lastOfDay.merge(day, v, DocThinner::later);
            lastOfWeek.merge(day.with(DayOfWeek.MONDAY), v, DocThinner::later);
            newest = newest == null ? v : later(newest, v);
        }
        Set<Long> keep = new HashSet<>();
        for (VersionTime v : versions) {
            LocalDate day = v.at().atZone(SEOUL).toLocalDate();
            Duration age = Duration.between(v.at(), now);
            boolean stays = v == newest || age.compareTo(EVERY) <= 0
                    || v.restoredAt() != null && !v.restoredAt().isBefore(now.minus(RESTORED))
                    || age.compareTo(DAILY) <= 0 && lastOfDay.get(day) == v
                    || lastOfWeek.get(day.with(DayOfWeek.MONDAY)) == v;
            if (stays) keep.add(v.id());
        }
        return keep;
    }

    private static VersionTime later(VersionTime a, VersionTime b) {
        return a.seq() > b.seq() ? a : b;
    }
}
