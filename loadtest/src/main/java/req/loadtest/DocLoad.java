package req.loadtest;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.lang.management.ManagementFactory;
import java.net.URI;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLongArray;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/**
 * The co-edited document's load test (Y1): {@code --typists} people in one 화면 document typing at human speed, with
 * {@code --idle} more signed in elsewhere holding a list's socket open. The keystrokes are real Yjs updates
 * ({@code loadtest/doc/generate.mjs}: one update per keystroke, the editor's document shape), sent with an awareness
 * update each, as the web client does.
 *
 * <ul>
 *   <li>relay: from a keystroke's send to each other typist's receipt of it.</li>
 *   <li>ack: from a keystroke's send to the server's ACK (stored, in order).</li>
 *   <li>Compaction: with {@code --compact answer} a typist the server grants it answers with the whole document state
 *       at the first checkpoint that holds every keystroke sent so far, as a browser does with its doc's state. With
 *       {@code never} nobody answers until the typing ends: the log piles up, a join is measured, then the typists
 *       answer, and once the server has kept a snapshot the join is measured again.</li>
 *   <li>join: a fresh socket of user 1, from the handshake to SYNCED, with the bytes received; {@code --dump} keeps the
 *       last join's frames for {@code generate.mjs --apply} (how long a browser takes to apply them).</li>
 *   <li>server CPU from /actuator/metrics (the server must expose it), and the load average of this machine.</li>
 * </ul>
 * Users load001… must exist (LoadTest --setup); they are BAs of 증거금, so all of them may write the document.
 */
final class DocLoad {

    static final String USAGE = """
            usage: LoadTest doc --base http://host:port --data doc-updates.bin [--typists 50] [--idle 500]
                                [--every 300] [--duration 300s] [--compact answer|never] [--joins 5] [--dump join.bin]
                                (with --compact never the join after compaction goes to join.bin.compacted)""";
    static final DateTimeFormatter CLOCK = DateTimeFormatter.ofPattern("HH:mm:ss");
    static final long RELAY_P95_LIMIT_MS = 200;
    static final long JOIN_LIMIT_MS = 2_000;

    record Options(URI base, Path data, int typists, int idle, long everyMs, Duration duration, boolean answer, int joins,
            Path dump) {

        static Options parse(String[] args) {
            Map<String, String> a = new HashMap<>();
            for (int i = 0; i < args.length; i++) {
                if (!args[i].startsWith("--") || i + 1 >= args.length) throw new IllegalArgumentException("unexpected argument: " + args[i]);
                a.put(args[i], args[++i]);
            }
            String base = a.remove("--base");
            String data = a.remove("--data");
            if (base == null || data == null) throw new IllegalArgumentException("--base and --data are required");
            String compact = a.getOrDefault("--compact", "answer");
            a.remove("--compact");
            if (!compact.equals("answer") && !compact.equals("never")) throw new IllegalArgumentException("--compact answer|never");
            String dump = a.remove("--dump");
            var o = new Options(URI.create(base.replaceAll("/+$", "")), Path.of(data), num(a.remove("--typists"), 50),
                    num(a.remove("--idle"), 500), num(a.remove("--every"), 300), duration(a.remove("--duration")),
                    compact.equals("answer"), num(a.remove("--joins"), 5), dump == null ? null : Path.of(dump));
            if (!a.isEmpty()) throw new IllegalArgumentException("unknown option: " + a.keySet().iterator().next());
            return o;
        }

        private static int num(String s, int otherwise) {
            return s == null ? otherwise : Integer.parseInt(s);
        }

        private static Duration duration(String s) {
            if (s == null) return Duration.ofMinutes(5);
            Matcher m = Pattern.compile("(\\d+)(s|m)").matcher(s);
            if (!m.matches()) throw new IllegalArgumentException("bad duration: " + s);
            long n = Long.parseLong(m.group(1));
            return m.group(2).equals("m") ? Duration.ofMinutes(n) : Duration.ofSeconds(n);
        }
    }

    /** What generate.mjs wrote. */
    record Data(int typists, int steps, int every, int[] clients, byte[][][] updates, byte[][] states, byte[][] vectors,
            String readable) {

        static Data read(Path file) {
            try (var in = new DataInputStream(Files.newInputStream(file))) {
                byte[] magic = in.readNBytes(4);
                if (!new String(magic, StandardCharsets.US_ASCII).equals("YDL1")) throw new IllegalArgumentException(file + " is not from generate.mjs");
                int typists = in.readInt();
                int steps = in.readInt();
                int every = in.readInt();
                int[] clients = new int[typists];
                byte[][][] updates = new byte[typists][steps][];
                for (int t = 0; t < typists; t++) {
                    clients[t] = in.readInt();
                    for (int s = 0; s < steps; s++) updates[t][s] = bytes(in);
                }
                int checkpoints = steps / every;
                byte[][] states = new byte[checkpoints][];
                byte[][] vectors = new byte[checkpoints][];
                for (int c = 0; c < checkpoints; c++) {
                    states[c] = bytes(in);
                    vectors[c] = bytes(in);
                }
                return new Data(typists, steps, every, clients, updates, states, vectors, new String(bytes(in), StandardCharsets.UTF_8));
            } catch (IOException e) {
                throw new UncheckedIOException(e);
            }
        }

        private static byte[] bytes(DataInputStream in) throws IOException {
            return in.readNBytes(in.readInt());
        }
    }

    public static void main(String[] args) {
        Options o;
        try {
            o = Options.parse(args);
        } catch (IllegalArgumentException e) {
            System.err.println(e.getMessage());
            System.err.println(USAGE);
            System.exit(2);
            return;
        }
        boolean pass = new DocLoad(o).run();
        System.exit(pass ? 0 : 1);
    }

    private final Options o;
    private final Data data;
    private final Recorder rec = new Recorder();
    private final Client client;
    /** Which typist's which keystroke an update is, by its bytes. */
    private final Map<ByteBuffer, int[]> keystroke = new HashMap<>();
    private final AtomicLongArray[] sentAt;
    /** Per typist, how many keystrokes it has sent. */
    private final AtomicInteger[] sent;
    private final AtomicBoolean answering = new AtomicBoolean();
    private final AtomicInteger compactionsKept = new AtomicInteger();
    private final AtomicInteger compactionsRefused = new AtomicInteger();
    private final AtomicInteger compactionsAnswered = new AtomicInteger();
    private final AtomicInteger readablesAnswered = new AtomicInteger();
    private final AtomicInteger denied = new AtomicInteger();
    private final List<Double> cpu = new ArrayList<>();

    DocLoad(Options o) {
        this.o = o;
        this.data = Data.read(o.data());
        if (o.typists() > data.typists()) throw new IllegalArgumentException("the data has " + data.typists() + " typists");
        this.client = new Client(o.base(), rec);
        sentAt = new AtomicLongArray[o.typists()];
        sent = new AtomicInteger[o.typists()];
        for (int t = 0; t < o.typists(); t++) {
            sentAt[t] = new AtomicLongArray(data.steps());
            sent[t] = new AtomicInteger();
            for (int s = 0; s < data.steps(); s++) keystroke.put(ByteBuffer.wrap(data.updates()[t][s]), new int[] {t, s});
        }
    }

    static void log(String line) {
        System.out.println("[" + LocalTime.now().format(CLOCK) + "] " + line);
    }

    static String load() {
        return String.format("%.2f", ManagementFactory.getOperatingSystemMXBean().getSystemLoadAverage());
    }

    boolean run() {
        try {
            log("load average " + load());
            Client.Session lead = signIn(1);
            long project = lead.get("/api/projects").ok().get(0).get("id").asLong();
            long biz = 0;
            for (JsonNode b : lead.get("/api/projects/" + project + "/biz").ok()) if (b.get("code").asString().equals("MG")) biz = b.get("id").asLong();
            JsonNode made = lead.post("/api/projects/" + project + "/batch",
                    Map.of("creates", List.of(Map.of("type", "SCREEN", "values", Map.of("name", "문서 부하 " + System.currentTimeMillis(), "biz", biz))))).ok();
            long item = made.get("createdIds").get(0).asLong();
            log("document of item " + item);

            int people = Math.max(o.typists(), o.idle());
            List<Client.Session> sessions = signInAll(people);
            List<Client.Sock> idle = new ArrayList<>();
            long t0 = System.nanoTime();
            for (int i = 0; i < o.idle(); i++) {
                var s = client.new Sock(sessions.get(i), project, (type, text, at) -> { }, () -> { });
                idle.add(s);
            }
            runAll(idle, s -> {
                s.connect();
                s.sub("SCREEN");
            });
            log(String.format("opened %d idle list sockets in %,d ms", idle.size(), (System.nanoTime() - t0) / 1_000_000));

            List<Typist> typists = new ArrayList<>();
            for (int t = 0; t < o.typists(); t++) typists.add(new Typist(t, sessions.get(t), item));
            t0 = System.nanoTime();
            runAll(typists, Typist::open);
            log(String.format("%d typists in the document in %,d ms", typists.size(), (System.nanoTime() - t0) / 1_000_000));

            answering.set(o.answer());
            Thread sampler = Thread.ofVirtual().start(() -> sampleCpu(lead));
            log("typing for " + o.duration().toSeconds() + "s, a keystroke every ~" + o.everyMs() + " ms each; load average " + load());
            long until = System.nanoTime() + o.duration().toNanos();
            CountDownLatch done = new CountDownLatch(typists.size());
            for (Typist ty : typists) Thread.ofVirtual().start(() -> {
                try {
                    ty.type(until);
                } finally {
                    done.countDown();
                }
            });
            done.await();
            log("typing done; load average " + load());
            long drainUntil = System.nanoTime() + TimeUnit.SECONDS.toNanos(60);
            while (typists.stream().anyMatch(ty -> !ty.acks.isEmpty()) && System.nanoTime() < drainUntil) Thread.sleep(100);
            sampler.interrupt();

            List<Long> before = joins(item, "join", o.dump());
            List<Long> after = List.of();
            if (!o.answer()) {
                int kept = compactionsKept.get();
                answering.set(true);
                log("the typists answer compaction now; waiting for the server to grant it");
                long wait = System.nanoTime() + TimeUnit.SECONDS.toNanos(180);
                while (compactionsKept.get() == kept && System.nanoTime() < wait) Thread.sleep(200);
                if (compactionsKept.get() == kept) rec.error("no compaction kept within 180s after the typing");
                else after = joins(item, "join after compaction", o.dump() == null ? null : o.dump().resolveSibling(o.dump().getFileName() + ".compacted"));
            }
            int stored = typists.stream().mapToInt(ty -> ty.lastAck).max().orElse(0);
            for (Typist ty : typists) ty.close();
            for (Client.Sock s : idle) s.close();
            return report(typists, stored, before, after);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        } catch (RuntimeException e) {
            System.err.println("load test aborted: " + e.getMessage());
            e.printStackTrace();
            return false;
        } finally {
            client.close();
        }
    }

    private Client.Session signIn(int n) {
        Client.Session s = client.session(String.format("load%03d", n));
        s.post("/api/auth/login", Map.of("login", s.login, "password", LoadTest.PASSWORD)).ok();
        return s;
    }

    private List<Client.Session> signInAll(int n) {
        long t0 = System.nanoTime();
        Client.Session[] out = new Client.Session[n];
        List<Integer> ids = new ArrayList<>();
        for (int i = 0; i < n; i++) ids.add(i);
        runAll(ids, i -> out[i] = signIn(i + 1));
        log(String.format("signed in %d users in %,d ms", n, (System.nanoTime() - t0) / 1_000_000));
        return List.of(out);
    }

    /** Runs the work for each, 50 at a time, and waits for all. */
    private <T> void runAll(List<T> all, java.util.function.Consumer<T> work) {
        Semaphore gate = new Semaphore(50);
        CountDownLatch done = new CountDownLatch(all.size());
        for (T x : all) {
            client.threads.execute(() -> {
                try {
                    gate.acquire();
                    try {
                        work.accept(x);
                    } finally {
                        gate.release();
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                } catch (RuntimeException e) {
                    rec.error(e.toString());
                } finally {
                    done.countDown();
                }
            });
        }
        try {
            done.await();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private void sampleCpu(Client.Session lead) {
        try {
            while (!Thread.currentThread().isInterrupted()) {
                Thread.sleep(5_000);
                Client.Res r = lead.get("/actuator/metrics/process.cpu.usage");
                if (r.status() != 200) {
                    log("server CPU: /actuator/metrics answered " + r.status() + " (start the server with metrics exposed)");
                    return;
                }
                double v = r.json().path("measurements").get(0).path("value").asDouble();
                synchronized (cpu) {
                    cpu.add(v);
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /** Fresh sockets of user 1 joining the document one after another: handshake to SYNCED; the last one's frames to {@code dump}. */
    private List<Long> joins(long item, String what, Path dump) {
        Client.Session s = signIn(1);
        List<Long> micros = new ArrayList<>();
        for (int i = 0; i < o.joins(); i++) {
            Joiner j = new Joiner(dump != null && i == o.joins() - 1);
            long t0 = System.nanoTime();
            WebSocket ws = s.sockets().newWebSocketBuilder().header("Cookie", s.cookieHeader()).header("Origin", o.base().toString())
                    .buildAsync(docUri(item), j).orTimeout(30, TimeUnit.SECONDS).join();
            j.synced.orTimeout(60, TimeUnit.SECONDS).join();
            long us = (System.nanoTime() - t0) / 1_000;
            micros.add(us);
            rec.add(what, us);
            log(String.format("%s: %,d ms, %,d bytes in %,d frames, head %d", what, us / 1_000, j.bytes, j.frames, j.head));
            ws.sendClose(WebSocket.NORMAL_CLOSURE, "done").orTimeout(5, TimeUnit.SECONDS).exceptionally(e -> null).join();
            if (j.keep != null) {
                try {
                    Files.write(dump, j.keep.toByteArray());
                } catch (IOException e) {
                    throw new UncheckedIOException(e);
                }
            }
        }
        return micros;
    }

    private URI docUri(long item) {
        return URI.create(o.base().toString().replaceFirst("^http", "ws") + "/ws/doc/" + item);
    }

    private boolean report(List<Typist> typists, int stored, List<Long> before, List<Long> after) {
        long[] relay = rec.sorted("relay");
        long[] ack = rec.sorted("ack");
        int keystrokes = typists.stream().mapToInt(ty -> sent[ty.t].get()).sum();
        System.out.println();
        System.out.printf("typists          %d (and %d idle list sockets)%n", typists.size(), o.idle());
        System.out.printf("keystrokes       %,d sent, last stored seq %,d%n", keystrokes, stored);
        System.out.printf("relay            %s%n", Recorder.row(relay));
        System.out.printf("ack              %s%n", Recorder.row(ack));
        System.out.printf("compaction       %d answered, %d kept, %d refused%n", compactionsAnswered.get(), compactionsKept.get(), compactionsRefused.get());
        System.out.printf("readable copies  %d answered%n", readablesAnswered.get());
        synchronized (cpu) {
            if (!cpu.isEmpty()) {
                double max = cpu.stream().mapToDouble(d -> d).max().orElse(0);
                double mean = cpu.stream().mapToDouble(d -> d).average().orElse(0);
                System.out.printf("server CPU       mean %.1f%%, max %.1f%% of all cores (%d samples of 5s)%n", mean * 100, max * 100, cpu.size());
            }
        }
        System.out.printf("join             %s%n", joinRow(before));
        if (!o.answer()) System.out.printf("join compacted   %s%n", joinRow(after));
        System.out.printf("refused, closed  %d denied, %d disconnects, %d errors%n", denied.get(), rec.disconnects.get(), rec.errors.get());
        System.out.printf("load average     %s%n", load());
        rec.errorSamples().forEach(e -> System.out.println("  " + e));
        boolean pass = rec.errors.get() == 0 && denied.get() == 0 && keystrokes == stored
                && Recorder.pct(relay, 95) < RELAY_P95_LIMIT_MS
                && before.stream().allMatch(us -> us < JOIN_LIMIT_MS * 1_000) && after.stream().allMatch(us -> us < JOIN_LIMIT_MS * 1_000);
        if (keystrokes != stored) System.out.printf("LOST: %,d keystrokes sent, %,d stored%n", keystrokes, stored);
        System.out.println(pass ? "PASS" : "FAIL");
        return pass;
    }

    private static String joinRow(List<Long> micros) {
        if (micros.isEmpty()) return "none";
        return micros.stream().map(us -> String.format("%,d", us / 1_000)).reduce((a, b) -> a + ", " + b).orElse("") + " ms";
    }

    // ---- the protocol (req.doc.YProtocol): lib0 varuints

    static void varUint(ByteArrayOutputStream out, long n) {
        while (n > 0x7f) {
            out.write((int) (n & 0x7f) | 0x80);
            n >>>= 7;
        }
        out.write((int) n);
    }

    static void varBytes(ByteArrayOutputStream out, byte[] b) {
        varUint(out, b.length);
        out.write(b, 0, b.length);
    }

    static byte[] message(int type, java.util.function.Consumer<ByteArrayOutputStream> body) {
        var out = new ByteArrayOutputStream();
        varUint(out, type);
        body.accept(out);
        return out.toByteArray();
    }

    /** Reads lib0 from a frame. */
    static final class Reader {
        final byte[] b;
        int pos;

        Reader(byte[] b) {
            this.b = b;
        }

        boolean more() {
            return pos < b.length;
        }

        long varUint() {
            long n = 0;
            int shift = 0;
            while (true) {
                int x = b[pos++] & 0xff;
                n |= (long) (x & 0x7f) << shift;
                if (x < 0x80) return n;
                shift += 7;
            }
        }

        byte[] varBytes() {
            int len = (int) varUint();
            byte[] out = java.util.Arrays.copyOfRange(b, pos, pos + len);
            pos += len;
            return out;
        }
    }

    /** Collects a binary message's parts. */
    abstract static class Binary implements WebSocket.Listener {
        private final ByteArrayOutputStream part = new ByteArrayOutputStream();

        @Override
        public void onOpen(WebSocket ws) {
            ws.request(Long.MAX_VALUE);
        }

        @Override
        public CompletionStage<?> onBinary(WebSocket ws, ByteBuffer data, boolean last) {
            byte[] chunk = new byte[data.remaining()];
            data.get(chunk);
            part.write(chunk, 0, chunk.length);
            if (last) {
                byte[] frame = part.toByteArray();
                part.reset();
                frame(frame, System.nanoTime());
            }
            return null;
        }

        abstract void frame(byte[] frame, long at);
    }

    final class Joiner extends Binary {
        final CompletableFuture<Void> synced = new CompletableFuture<>();
        final ByteArrayOutputStream keep;
        long bytes;
        int frames;
        long head;

        Joiner(boolean keep) {
            this.keep = keep ? new ByteArrayOutputStream() : null;
        }

        @Override
        void frame(byte[] frame, long at) {
            bytes += frame.length;
            frames++;
            if (keep != null && !synced.isDone()) {
                try {
                    new DataOutputStream(keep).writeInt(frame.length);
                } catch (IOException e) {
                    throw new UncheckedIOException(e);
                }
                keep.write(frame, 0, frame.length);
            }
            Reader r = new Reader(frame);
            while (r.more()) {
                int type = (int) r.varUint();
                switch (type) {
                    case 0 -> {
                        r.varUint();
                        r.varBytes();
                    }
                    case 1 -> r.varBytes();
                    case 100 -> {
                        head = r.varUint();
                        r.varUint();
                        synced.complete(null);
                    }
                    default -> {
                        return;
                    }
                }
            }
        }

        @Override
        public CompletionStage<?> onClose(WebSocket ws, int code, String reason) {
            synced.completeExceptionally(new IllegalStateException("join closed " + code + " " + reason));
            return null;
        }
    }

    /** One person typing in the document: a keystroke and its caret every {@code --every} ms or so. */
    final class Typist extends Binary {
        final int t;
        final Client.Session session;
        final long item;
        final ConcurrentLinkedQueue<Long> acks = new ConcurrentLinkedQueue<>();
        final CompletableFuture<Void> synced = new CompletableFuture<>();
        volatile int lastAck;
        private WebSocket ws;
        private CompletableFuture<WebSocket> sending;
        private long clock;

        Typist(int t, Client.Session session, long item) {
            this.t = t;
            this.session = session;
            this.item = item;
        }

        void open() {
            WebSocket w = session.sockets().newWebSocketBuilder().header("Cookie", session.cookieHeader()).header("Origin", o.base().toString())
                    .connectTimeout(Duration.ofSeconds(10)).buildAsync(docUri(item), this).orTimeout(30, TimeUnit.SECONDS).join();
            synchronized (this) {
                ws = w;
                sending = CompletableFuture.completedFuture(w);
            }
            synced.orTimeout(60, TimeUnit.SECONDS).join();
        }

        synchronized void send(byte[] m) {
            sending = sending.thenCompose(w -> w.sendBinary(ByteBuffer.wrap(m), true));
        }

        void type(long untilNanos) {
            Random random = new Random(t);
            try {
                Thread.sleep(random.nextLong(o.everyMs()));
                for (int s = 0; s < data.steps() && System.nanoTime() < untilNanos; s++) {
                    byte[] update = data.updates()[t][s];
                    long now = System.nanoTime();
                    sentAt[t].set(s, now);
                    acks.add(now);
                    sent[t].incrementAndGet();
                    send(message(0, out -> {
                        varUint(out, 2);
                        varBytes(out, update);
                    }));
                    send(awareness(s));
                    Thread.sleep(o.everyMs() / 2 + random.nextLong(o.everyMs()));
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }

        /** The caret after keystroke {@code s}, shaped as y-prosemirror's relative positions. */
        private byte[] awareness(int s) {
            String state = "{\"cursor\":{\"anchor\":{\"type\":{\"client\":" + data.clients()[t] + ",\"clock\":0},\"tname\":null,\"item\":{\"client\":"
                    + data.clients()[t] + ",\"clock\":" + s + "},\"assoc\":0},\"head\":{\"type\":{\"client\":" + data.clients()[t]
                    + ",\"clock\":0},\"tname\":null,\"item\":{\"client\":" + data.clients()[t] + ",\"clock\":" + s + "},\"assoc\":0}}}";
            var entries = new ByteArrayOutputStream();
            varUint(entries, 1);
            varUint(entries, data.clients()[t] & 0xffffffffL);
            varUint(entries, ++clock);
            varBytes(entries, state.getBytes(StandardCharsets.UTF_8));
            return message(1, out -> varBytes(out, entries.toByteArray()));
        }

        @Override
        void frame(byte[] frame, long at) {
            Reader r = new Reader(frame);
            while (r.more()) {
                int type = (int) r.varUint();
                switch (type) {
                    case 0 -> {
                        r.varUint();
                        byte[] update = r.varBytes();
                        if (!synced.isDone()) continue;
                        int[] k = keystroke.get(ByteBuffer.wrap(update));
                        if (k == null || k[0] == t) continue;
                        long sentNanos = sentAt[k[0]].get(k[1]);
                        if (sentNanos > 0) rec.add("relay", (at - sentNanos) / 1_000);
                    }
                    case 1 -> r.varBytes();
                    case 2 -> {
                        r.varUint();
                        r.varBytes();
                        denied.incrementAndGet();
                        rec.error("typist " + t + " refused");
                    }
                    case 3 -> { }
                    case 100 -> {
                        r.varUint();
                        r.varUint();
                        synced.complete(null);
                    }
                    case 101 -> {
                        lastAck = (int) r.varUint();
                        Long sentNanos = acks.poll();
                        if (sentNanos != null) rec.add("ack", (at - sentNanos) / 1_000);
                    }
                    case 102 -> {
                        long seq = r.varUint();
                        if (answering.get()) compact(seq);
                    }
                    case 104 -> {
                        r.varUint();
                        if (r.varUint() == 1) compactionsKept.incrementAndGet();
                        else compactionsRefused.incrementAndGet();
                    }
                    case 105 -> {
                        long seq = r.varUint();
                        readablesAnswered.incrementAndGet();
                        send(message(106, out -> {
                            varUint(out, seq);
                            varBytes(out, data.readable().getBytes(StandardCharsets.UTF_8));
                        }));
                    }
                    default -> {
                        rec.error("typist " + t + ": unknown message " + type);
                        return;
                    }
                }
            }
        }

        /** The whole document at the first checkpoint that holds every keystroke sent so far. */
        private void compact(long seq) {
            int most = 0;
            for (AtomicInteger n : sent) most = Math.max(most, n.get());
            int c = Math.min(data.states().length - 1, Math.max(0, (most + data.every() - 1) / data.every() - 1));
            compactionsAnswered.incrementAndGet();
            send(message(103, out -> {
                varUint(out, seq);
                varBytes(out, data.states()[c]);
                varBytes(out, data.vectors()[c]);
            }));
        }

        @Override
        public CompletionStage<?> onClose(WebSocket w, int code, String reason) {
            if (code != WebSocket.NORMAL_CLOSURE) {
                rec.disconnects.incrementAndGet();
                rec.error("typist " + t + " closed " + code + " " + reason);
            }
            synced.completeExceptionally(new IllegalStateException("closed " + code));
            return null;
        }

        void close() {
            WebSocket w = ws;
            if (w != null) w.sendClose(WebSocket.NORMAL_CLOSURE, "done").orTimeout(5, TimeUnit.SECONDS).exceptionally(e -> null).join();
        }
    }
}
