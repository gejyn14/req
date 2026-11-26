package req.loadtest;

import com.sun.management.OperatingSystemMXBean;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.PrintWriter;
import java.io.UncheckedIOException;
import java.lang.management.ManagementFactory;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.IntSupplier;
import tools.jackson.databind.JsonNode;

/**
 * What the server and its database were doing while the users worked, sampled beside them: the server's own gauges every
 * second (pool, heap, GC, CPU, from {@code /actuator/metrics}), the load generator's CPU and the host's load, and, with a
 * database URL, the change queue every 250 ms through {@code psql}: each lane's oldest waiting row, parked rows, and the
 * client backends active and waiting on a lock.
 */
final class Probes {

    static final String[] LANES = {"FLOW", "IMPACT", "NOTIFY"};
    /** The columns of a server sample. */
    static final String[] SERVER = {"pool_active", "pool_pending", "heap_mb", "gc_count", "gc_ms", "gc_max_ms", "server_cpu_pct", "host_cpu_pct",
            "loadgen_cpu_pct", "load1", "sockets", "signed_in"};

    private final Client.Session probe;
    private final String dbUrl;
    private final IntSupplier sockets;
    private final IntSupplier signedIn;
    private final Recorder rec;
    private final AtomicBoolean running = new AtomicBoolean();
    private final List<double[]> server = new ArrayList<>();
    /** at_ms, then per lane: rows, lag ms; then parked, active backends, lock waits. */
    private final List<long[]> queue = new ArrayList<>();
    private final OperatingSystemMXBean os = (OperatingSystemMXBean) ManagementFactory.getOperatingSystemMXBean();
    private Thread serverThread;
    private Thread queueThread;
    private Process psql;
    private boolean metricsExposed = true;
    private double gcCount0 = Double.NaN;
    private double gcSeconds0 = Double.NaN;

    Probes(Client client, String dbUrl, IntSupplier sockets, IntSupplier signedIn) {
        this.probe = client.session("probe");
        this.rec = client.rec;
        this.dbUrl = dbUrl;
        this.sockets = sockets;
        this.signedIn = signedIn;
    }

    void start() {
        running.set(true);
        serverThread = Thread.ofVirtual().start(() -> every(1_000, this::sampleServer));
        if (dbUrl != null) {
            try {
                psql = new ProcessBuilder("psql", dbUrl, "-X", "-A", "-t", "-q").redirectErrorStream(true).start();
            } catch (IOException e) {
                throw new UncheckedIOException("psql would not start", e);
            }
            queueThread = Thread.ofVirtual().start(() -> every(250, this::sampleQueue));
        }
    }

    void stop() {
        running.set(false);
        for (Thread t : new Thread[] {serverThread, queueThread}) {
            if (t == null) continue;
            try {
                t.join(5_000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        if (psql != null) psql.destroy();
    }

    boolean sampledQueue() {
        return dbUrl != null && !queue.isEmpty();
    }

    boolean sampledServer() {
        return metricsExposed && !server.isEmpty();
    }

    private void every(long ms, Runnable sample) {
        long next = System.nanoTime();
        while (running.get()) {
            try {
                sample.run();
            } catch (RuntimeException e) {
                rec.error("probe: " + e);
            }
            next += TimeUnit.MILLISECONDS.toNanos(ms);
            long wait = (next - System.nanoTime()) / 1_000_000;
            if (wait > 0) {
                try {
                    Thread.sleep(wait);
                } catch (InterruptedException e) {
                    return;
                }
            }
        }
    }

    private void sampleServer() {
        double[] row = new double[SERVER.length + 1];
        row[0] = rec.sinceStartMs();
        if (metricsExposed) {
            row[1] = metric("hikaricp.connections.active", "VALUE");
            row[2] = metric("hikaricp.connections.pending", "VALUE");
            row[3] = metric("jvm.memory.used?tag=area:heap", "VALUE") / 1e6;
            // a server that has not paused yet has no jvm.gc.pause: none so far, not a server without metrics
            Client.Res pauses = probe.get("/actuator/metrics/jvm.gc.pause");
            JsonNode gc = pauses.status() == 404 ? null : pauses.json();
            double count = gc == null ? 0 : stat(gc, "COUNT"), seconds = gc == null ? 0 : stat(gc, "TOTAL_TIME");
            if (Double.isNaN(gcCount0)) {
                gcCount0 = count;
                gcSeconds0 = seconds;
            }
            row[4] = count - gcCount0;
            row[5] = (seconds - gcSeconds0) * 1000;
            row[6] = gc == null ? 0 : stat(gc, "MAX") * 1000;
            row[7] = metric("process.cpu.usage", "VALUE") * 100;
            row[8] = metric("system.cpu.usage", "VALUE") * 100;
        }
        row[9] = os.getProcessCpuLoad() * 100;
        row[10] = os.getSystemLoadAverage();
        row[11] = sockets.getAsInt();
        row[12] = signedIn.getAsInt();
        synchronized (server) {
            server.add(row);
        }
    }

    private double metric(String name, String statistic) {
        return stat(metricNode(name), statistic);
    }

    private JsonNode metricNode(String name) {
        Client.Res r = probe.get("/actuator/metrics/" + name);
        if (r.status() == 404) {
            metricsExposed = false;
            return null;
        }
        return r.json();
    }

    private static double stat(JsonNode n, String statistic) {
        if (n == null) return Double.NaN;
        for (JsonNode m : n.path("measurements")) if (m.path("statistic").asString().equals(statistic)) return m.path("value").asDouble();
        return Double.NaN;
    }

    private static final String QUEUE_SQL = """
            select coalesce((select string_agg(lane || ':' || n || ':' || oldest, ',') from (select lane, count(*) n, \
            (extract(epoch from min(at)) * 1000)::bigint oldest from change_queue where not_before <> 'infinity' group by lane) q), '') \
            || '|' || (select count(*) from change_queue where not_before = 'infinity') \
            || '|' || (select count(*) from pg_stat_activity where backend_type = 'client backend' and state = 'active' and pid <> pg_backend_pid()) \
            || '|' || (select count(*) from pg_stat_activity where backend_type = 'client backend' and wait_event_type = 'Lock');
            """;

    private BufferedReader psqlOut;
    private PrintWriter psqlIn;

    /** Each lane's age is the host clock less its oldest row's {@code at}, which the server wrote from the same clock. */
    private void sampleQueue() {
        if (psqlIn == null) {
            psqlIn = new PrintWriter(psql.getOutputStream(), true, StandardCharsets.UTF_8);
            psqlOut = new BufferedReader(new InputStreamReader(psql.getInputStream(), StandardCharsets.UTF_8));
        }
        psqlIn.println(QUEUE_SQL.replace("\n", " "));
        String line;
        try {
            line = psqlOut.readLine();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        long now = System.currentTimeMillis();
        if (line == null) throw new IllegalStateException("psql ended");
        String[] parts = line.split("\\|", -1);
        if (parts.length != 4) throw new IllegalStateException("psql answered: " + line);
        long[] row = new long[1 + 2 * LANES.length + 3];
        row[0] = rec.sinceStartMs();
        if (!parts[0].isEmpty()) {
            for (String lane : parts[0].split(",")) {
                String[] f = lane.split(":");
                int i = Arrays.asList(LANES).indexOf(f[0]);
                row[1 + 2 * i] = Long.parseLong(f[1]);
                row[2 + 2 * i] = Math.max(0, now - Long.parseLong(f[2]));
            }
        }
        row[1 + 2 * LANES.length] = Long.parseLong(parts[1].trim());
        row[2 + 2 * LANES.length] = Long.parseLong(parts[2].trim());
        row[3 + 2 * LANES.length] = Long.parseLong(parts[3].trim());
        synchronized (queue) {
            queue.add(row);
        }
    }

    // ---- summaries

    /** Column {@code c} (1-based, as in {@link #SERVER}) of the server samples, sorted. */
    double[] serverColumn(int c) {
        synchronized (server) {
            return server.stream().mapToDouble(r -> r[c]).filter(v -> !Double.isNaN(v)).sorted().toArray();
        }
    }

    /** One lane's lag in microseconds over every sample, sorted (0 while it had no row). */
    long[] lag(String lane) {
        int i = Arrays.asList(LANES).indexOf(lane);
        synchronized (queue) {
            return queue.stream().mapToLong(r -> r[2 + 2 * i] * 1000).sorted().toArray();
        }
    }

    long maxRows(String lane) {
        int i = Arrays.asList(LANES).indexOf(lane);
        synchronized (queue) {
            return queue.stream().mapToLong(r -> r[1 + 2 * i]).max().orElse(0);
        }
    }

    /** The most parked rows any sample saw. */
    long parked() {
        return maxQueueColumn(0);
    }

    long maxQueueColumn(int offset) {
        synchronized (queue) {
            return queue.stream().mapToLong(r -> r[1 + 2 * LANES.length + offset]).max().orElse(0);
        }
    }

    int queueSamples() {
        synchronized (queue) {
            return queue.size();
        }
    }

    static double p(double[] sorted, double p) {
        if (sorted.length == 0) return Double.NaN;
        int i = (int) Math.ceil(p / 100.0 * sorted.length) - 1;
        return sorted[Math.clamp(i, 0, sorted.length - 1)];
    }

    void writeCsv(Path dir) {
        try {
            Files.createDirectories(dir);
            StringBuilder s = new StringBuilder("at_ms," + String.join(",", SERVER) + "\n");
            synchronized (server) {
                for (double[] r : server) {
                    for (int i = 0; i < r.length; i++) s.append(i == 0 ? "" : ",").append(i == 0 ? String.valueOf((long) r[i]) : String.format("%.2f", r[i]));
                    s.append('\n');
                }
            }
            Files.writeString(dir.resolve("server.csv"), s);
            StringBuilder q = new StringBuilder("at_ms");
            for (String l : LANES) q.append(',').append(l.toLowerCase()).append("_rows,").append(l.toLowerCase()).append("_lag_ms");
            q.append(",parked,pg_active,pg_lock_waits\n");
            synchronized (queue) {
                for (long[] r : queue) {
                    for (int i = 0; i < r.length; i++) q.append(i == 0 ? "" : ",").append(r[i]);
                    q.append('\n');
                }
            }
            Files.writeString(dir.resolve("queue.csv"), q);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** Each server column's index in a sample row. */
    static Map<String, Integer> serverColumns() {
        Map<String, Integer> m = new java.util.LinkedHashMap<>();
        for (int i = 0; i < SERVER.length; i++) m.put(SERVER[i], i + 1);
        return m;
    }
}
