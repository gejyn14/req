package req.loadtest;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicInteger;

/** Every timing of a run by name, each with when it was taken, and the run's errors. */
final class Recorder {

    /** One measurement's samples: microseconds, and milliseconds since the run began when each was taken. */
    static final class Series {
        private long[] at = new long[256];
        private long[] micros = new long[256];
        private int size;

        synchronized void add(long atMs, long us) {
            if (size == at.length) {
                at = Arrays.copyOf(at, size * 2);
                micros = Arrays.copyOf(micros, size * 2);
            }
            at[size] = atMs;
            micros[size++] = us;
        }

        synchronized long[] sorted() {
            long[] s = Arrays.copyOf(micros, size);
            Arrays.sort(s);
            return s;
        }

        synchronized String csv() {
            StringBuilder b = new StringBuilder("at_ms,us\n");
            for (int i = 0; i < size; i++) b.append(at[i]).append(',').append(micros[i]).append('\n');
            return b.toString();
        }
    }

    final long startNanos = System.nanoTime();
    private final Map<String, Series> series = new ConcurrentHashMap<>();
    final AtomicInteger errors = new AtomicInteger();
    final AtomicInteger serverErrors = new AtomicInteger();
    final AtomicInteger disconnects = new AtomicInteger();
    /** Socket opens that failed (a refused handshake, a timeout) and were tried again. */
    final AtomicInteger failedOpens = new AtomicInteger();
    private final Map<String, AtomicInteger> counts = new ConcurrentHashMap<>();
    private final ConcurrentLinkedQueue<String> errorSamples = new ConcurrentLinkedQueue<>();

    long sinceStartMs() {
        return (System.nanoTime() - startNanos) / 1_000_000;
    }

    void add(String name, long micros) {
        series.computeIfAbsent(name, k -> new Series()).add(sinceStartMs(), micros);
    }

    /** From a {@code System.nanoTime()} taken before the work to now. */
    void since(String name, long t0Nanos) {
        add(name, (System.nanoTime() - t0Nanos) / 1_000);
    }

    void count(String name) {
        counts.computeIfAbsent(name, k -> new AtomicInteger()).incrementAndGet();
    }

    int counted(String name) {
        AtomicInteger n = counts.get(name);
        return n == null ? 0 : n.get();
    }

    /**
     * While the server is being restarted on purpose (the restart drill), a failure is what every user would see then:
     * counted apart, and not an error of the run.
     */
    volatile boolean restarting;
    final AtomicInteger restartFailures = new AtomicInteger();
    private final ConcurrentLinkedQueue<String> restartSamples = new ConcurrentLinkedQueue<>();

    void error(String what) {
        if (restarting) {
            restartFailures.incrementAndGet();
            if (restartSamples.size() < 10) restartSamples.add(String.format("[%,d ms] %s", sinceStartMs(), what));
            return;
        }
        errors.incrementAndGet();
        if (errorSamples.size() < 30) errorSamples.add(String.format("[%,d ms] %s", sinceStartMs(), what));
    }

    List<String> restartSamples() {
        return new ArrayList<>(restartSamples);
    }

    long[] sorted(String name) {
        Series s = series.get(name);
        return s == null ? new long[0] : s.sorted();
    }

    /** Names that start with the prefix, sorted. */
    List<String> names(String prefix) {
        return series.keySet().stream().filter(n -> n.startsWith(prefix)).sorted().toList();
    }

    List<String> errorSamples() {
        return new ArrayList<>(errorSamples);
    }

    Map<String, Integer> counts() {
        Map<String, Integer> out = new TreeMap<>();
        counts.forEach((k, v) -> out.put(k, v.get()));
        return out;
    }

    void writeCsv(Path dir) {
        try {
            Files.createDirectories(dir);
            for (var e : series.entrySet()) Files.writeString(dir.resolve(e.getKey().replace('/', '_') + ".csv"), e.getValue().csv());
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** Microseconds in, milliseconds out; p100 is the maximum, NaN when there is no sample. */
    static double pct(long[] sorted, double p) {
        if (sorted.length == 0) return Double.NaN;
        int i = (int) Math.ceil(p / 100.0 * sorted.length) - 1;
        return sorted[Math.clamp(i, 0, sorted.length - 1)] / 1000.0;
    }

    /** "p50 / p95 / p99 / max (n)" in ms. */
    static String row(long[] s) {
        if (s.length == 0) return "no samples";
        return String.format("%,.1f / %,.1f / %,.1f / %,.1f ms (%,d)", pct(s, 50), pct(s, 95), pct(s, 99), pct(s, 100), s.length);
    }
}
