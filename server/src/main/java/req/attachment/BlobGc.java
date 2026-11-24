package req.attachment;

import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Every day at 03:00 Seoul time: deletes the blobs no attachment row refers to (removed attachments still do), with
 * their files, and upload temp files left by a crash.
 *
 * <p>Only blobs whose {@code blob_file.created_at} is more than {@link #GRACE} old go, in one {@code delete … returning},
 * and their files are deleted before that transaction commits. An upload upserts the blob's row (moving
 * {@code created_at} to now) before it puts the file in place, in its own transaction: if the GC got the row first, the
 * upload waits until the files are gone and then puts its own; if the upload got it first, the GC's delete waits and
 * then finds the row recent. Either way no upload loses its file.
 */
@Component
public class BlobGc {

    static final Duration GRACE = Duration.ofDays(1);
    private static final Logger log = LoggerFactory.getLogger(BlobGc.class);

    private final AttachmentRepository repo;
    private final BlobStore blobs;
    private final Clock clock;
    private final TransactionTemplate tx;

    public BlobGc(AttachmentRepository repo, BlobStore blobs, Clock clock, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.blobs = blobs;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    @Scheduled(cron = "0 0 3 * * *", zone = "Asia/Seoul")
    void nightly() {
        try {
            int n = collect();
            if (n > 0) log.info("Deleted {} attachment files no longer referred to", n);
        } catch (RuntimeException e) {
            log.error("Attachment file cleanup failed", e);
        }
    }

    /** One run; how many blobs it deleted. */
    public int collect() {
        Instant cutoff = clock.instant().minus(GRACE);
        Integer deleted = tx.execute(status -> {
            List<String> gone = repo.deleteUnreferencedBlobs(cutoff);
            for (String sha : gone) {
                try {
                    blobs.delete(sha);
                } catch (IOException e) {
                    log.warn("Could not delete the attachment file {}; it stays on disk", sha, e);
                }
            }
            return gone.size();
        });
        blobs.sweepTemps(cutoff);
        return deleted == null ? 0 : deleted;
    }
}
