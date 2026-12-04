package req.deck;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.time.Clock;
import java.time.Instant;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.attachment.BlobStore;
import req.attachment.BlobStore.Received;

/**
 * Draws the slides of uploaded versions into pictures, one version at a time on each of two threads, so a big deck takes
 * a few cores at most. A restart picks up the slides not drawn yet.
 */
@Component
class DeckDrawer {

    /** The picture's width in pixels: sharp on a wide screen at full size. */
    static final int WIDTH = 1920;
    static final int THUMB_WIDTH = 320;
    private static final Logger log = LoggerFactory.getLogger(DeckDrawer.class);

    private final DeckRepository repo;
    private final BlobStore blobs;
    private final DeckFonts fonts;
    private final Clock clock;
    private final TransactionTemplate tx;
    private final ExecutorService pool = Executors.newFixedThreadPool(2, Thread.ofPlatform().name("deck-draw-", 0).daemon().factory());

    DeckDrawer(DeckRepository repo, BlobStore blobs, DeckFonts fonts, Clock clock, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.blobs = blobs;
        this.fonts = fonts;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    @EventListener(ApplicationReadyEvent.class)
    public void onReady() {
        repo.undrawn().forEach(this::submit);
    }

    void submit(long versionId) {
        pool.submit(() -> draw(versionId));
    }

    void draw(long versionId) {
        DeckRepository.VersionRow v = repo.version(versionId).orElse(null);
        if (v == null) return;
        var todo = repo.slides(versionId).stream().filter(s -> s.image() == null && !s.failed()).toList();
        if (todo.isEmpty()) return;
        if (!fonts.canDraw()) {
            tx.executeWithoutResult(t -> todo.forEach(s -> repo.failed(versionId, s.no())));
            return;
        }
        try (DeckReader r = DeckReader.open(blobs.path(v.sha256()), fonts.family())) {
            for (DeckRepository.SlideRow s : todo) {
                try {
                    DeckReader.Drawn d = r.draw(s.no(), WIDTH, THUMB_WIDTH);
                    keep(versionId, s.no(), d);
                } catch (IOException | RuntimeException e) {
                    log.warn("Could not draw slide {} of 기획서 version {}", s.no(), versionId, e);
                    tx.executeWithoutResult(t -> repo.failed(versionId, s.no()));
                }
            }
        } catch (DeckReader.Unreadable e) {
            log.warn("Could not open 기획서 version {} to draw it", versionId, e);
            tx.executeWithoutResult(t -> todo.forEach(s -> repo.failed(versionId, s.no())));
        }
    }

    private void keep(long versionId, int no, DeckReader.Drawn d) throws IOException {
        Received image = blobs.receive(new ByteArrayInputStream(d.image()));
        Received thumb = null;
        try {
            thumb = blobs.receive(new ByteArrayInputStream(d.thumb()));
            Received t = thumb;
            tx.executeWithoutResult(s -> {
                Instant now = clock.instant();
                repo.touchBlob(image.sha256(), image.size(), now);
                repo.touchBlob(t.sha256(), t.size(), now);
                try {
                    blobs.keep(image);
                    blobs.keep(t);
                } catch (IOException e) {
                    throw new IllegalStateException("could not keep a slide picture", e);
                }
                repo.drawn(versionId, no, image.sha256(), t.sha256());
            });
        } finally {
            blobs.discard(image);
            if (thumb != null) blobs.discard(thumb);
        }
    }
}
