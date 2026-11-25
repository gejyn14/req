package req.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;

class SharedReadsTest {

    private final SharedReads<String, String> reads = new SharedReads<>();
    private final ExecutorService pool = Executors.newVirtualThreadPerTaskExecutor();

    /** Reads that each wait for their own latch: read n gives "r" + n. */
    private static final class Gated implements Supplier<String> {
        final AtomicInteger started = new AtomicInteger();
        final List<CountDownLatch> gates = List.of(new CountDownLatch(1), new CountDownLatch(1), new CountDownLatch(1));

        @Override
        public String get() {
            int n = started.incrementAndGet();
            try {
                gates.get(n - 1).await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                throw new IllegalStateException(e);
            }
            return "r" + n;
        }
    }

    private static void await(Supplier<Boolean> done) throws InterruptedException {
        long until = System.nanoTime() + 5_000_000_000L;
        while (!done.get() && System.nanoTime() < until) Thread.sleep(5);
        assertThat(done.get()).isTrue();
    }

    @Test
    void callersComingWhileAReadRunsWaitForItAndShareTheNextOne() throws Exception {
        Gated read = new Gated();
        Future<String> a = pool.submit(() -> reads.get("k", read));
        await(() -> read.started.get() == 1);
        Future<String> b = pool.submit(() -> reads.get("k", read));
        Future<String> c = pool.submit(() -> reads.get("k", read));
        Thread.sleep(100);
        assertThat(read.started.get()).as("no read of their own while one runs").isEqualTo(1);
        assertThat(b.isDone() || c.isDone()).isFalse();

        read.gates.get(0).countDown();
        assertThat(a.get(5, TimeUnit.SECONDS)).isEqualTo("r1");
        await(() -> read.started.get() == 2);
        // A caller coming while the second read runs does not take it: it may have started before what it must see.
        Future<String> d = pool.submit(() -> reads.get("k", read));
        Thread.sleep(50);
        read.gates.get(1).countDown();
        assertThat(b.get(5, TimeUnit.SECONDS)).isEqualTo("r2");
        assertThat(c.get(5, TimeUnit.SECONDS)).isEqualTo("r2");
        read.gates.get(2).countDown();
        assertThat(d.get(5, TimeUnit.SECONDS)).isEqualTo("r3");
        assertThat(read.started.get()).isEqualTo(3);
    }

    @Test
    void otherKeysDoNotWait() throws Exception {
        Gated read = new Gated();
        Future<String> a = pool.submit(() -> reads.get("k", read));
        await(() -> read.started.get() == 1);
        assertThat(pool.submit(() -> reads.get("other", () -> "x")).get(5, TimeUnit.SECONDS)).isEqualTo("x");
        read.gates.get(0).countDown();
        assertThat(a.get(5, TimeUnit.SECONDS)).isEqualTo("r1");
    }

    @Test
    void aFailedReadFailsEveryCallerSharingItAndTheNextCallerReadsAgain() throws Exception {
        CountDownLatch gate = new CountDownLatch(1);
        CountDownLatch inSecond = new CountDownLatch(1);
        AtomicInteger n = new AtomicInteger();
        Supplier<String> read = () -> {
            int i = n.incrementAndGet();
            try {
                if (i == 1) gate.await(10, TimeUnit.SECONDS);
                if (i == 2) inSecond.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                throw new IllegalStateException(e);
            }
            if (i == 2) throw new IllegalArgumentException("broken");
            return "ok" + i;
        };
        Future<String> a = pool.submit(() -> reads.get("k", read));
        await(() -> n.get() == 1);
        Future<String> b = pool.submit(() -> reads.get("k", read));
        Future<String> c = pool.submit(() -> reads.get("k", read));
        Thread.sleep(50);
        gate.countDown();
        assertThat(a.get(5, TimeUnit.SECONDS)).isEqualTo("ok1");
        inSecond.countDown();
        for (Future<String> f : List.of(b, c)) {
            assertThatThrownBy(f::get).cause().isInstanceOf(IllegalArgumentException.class).hasMessage("broken");
        }
        assertThat(reads.get("k", read)).isEqualTo("ok3");
    }

    @Test
    void aCallerAloneReadsAtOnceEveryTime() {
        AtomicInteger n = new AtomicInteger();
        assertThat(reads.get("k", () -> "v" + n.incrementAndGet())).isEqualTo("v1");
        assertThat(reads.get("k", () -> "v" + n.incrementAndGet())).isEqualTo("v2");
    }
}
