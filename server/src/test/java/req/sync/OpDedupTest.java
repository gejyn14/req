package req.sync;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.web.socket.TextMessage;

class OpDedupTest {

    private final OpDedup dedup = new OpDedup();
    private final AtomicInteger runs = new AtomicInteger();

    private TextMessage work() {
        return new TextMessage(("{\"n\":" + runs.incrementAndGet() + "}").getBytes());
    }

    @Test
    void repeatedOpIsAnsweredFromMemory() {
        TextMessage first = dedup.once(1, "a", this::work);
        TextMessage again = dedup.once(1, "a", this::work);
        assertThat(again.getPayload()).isEqualTo(first.getPayload());
        assertThat(runs).hasValue(1);
        dedup.once(2, "a", this::work); // another user's op with the same id is its own
        assertThat(runs).hasValue(2);
    }

    @Test
    void keepsTheLast1000OpsPerUser() {
        for (int i = 0; i <= OpDedup.PER_USER; i++) dedup.once(1, "op" + i, this::work);
        assertThat(runs).hasValue(1001);
        dedup.once(1, "op1000", this::work);
        assertThat(runs).hasValue(1001);
        dedup.once(1, "op0", this::work); // evicted
        assertThat(runs).hasValue(1002);
    }

    @Test
    void sameOpAtOnceRunsOnceAndBothGetTheAnswer() throws Exception {
        var started = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var first = CompletableFuture.supplyAsync(() -> dedup.once(1, "x", () -> {
            started.countDown();
            await(release);
            return work();
        }));
        assertThat(started.await(1, TimeUnit.SECONDS)).isTrue();
        var second = CompletableFuture.supplyAsync(() -> dedup.once(1, "x", this::work));
        Thread.sleep(50);
        assertThat(second).isNotDone();
        release.countDown();
        assertThat(second.get(1, TimeUnit.SECONDS).getPayload()).isEqualTo(first.get(1, TimeUnit.SECONDS).getPayload());
        assertThat(runs).hasValue(1);
    }

    private static void await(CountDownLatch latch) {
        try {
            latch.await();
        } catch (InterruptedException e) {
            throw new IllegalStateException(e);
        }
    }
}
