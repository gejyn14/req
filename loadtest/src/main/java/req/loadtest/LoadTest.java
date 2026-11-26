package req.loadtest;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.LongAdder;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The phase-1 load test (spec 6.14): many users on one list, through the server's REST and WebSocket APIs only.
 *
 * <ul>
 *   <li>{@code --setup} creates users load001… (BA in 증거금) through the admin API and does their first password change.</li>
 *   <li>{@code --seed N} adds N rows of {@code --type} in 증거금, in batches of {@value #SEED_CHUNK}. With
 *       {@code --duration 0s} the program stops there: setup and seed only, no run.</li>
 *   <li>The run signs every user in and opens a socket each: hello, sub, and the {@code focus} a list page sends when it
 *       opens. Then the first {@code --editors} users each edit a random row of their own share of the list every
 *       {@value #EDIT_EVERY_MS}ms, moving their focus to the cell first as the grid does. The value
 *       {@code lt:<epochNanos>:<userId>} carries its send time, so every socket that receives the change records how long
 *       it took. An edit answered BUSY goes out again after 3s, as the web client does, unless a later edit of the same
 *       row was sent meanwhile. A socket told {@code reload} (a batch of more than 500 rows) loads the list again at once,
 *       as the web client does, and the time each load took is printed.</li>
 *   <li>At the end it prints connected, disconnects, errors, edits sent and the propagation p50, p95 and p99, and exits
 *       1 when fewer sockets than users are open, any error happened, or p95 is 300ms or more.</li>
 *   <li>{@code --watchers N} (the morning's sign-in rush): N more users (numbered after the others; {@code --setup}
 *       creates them too) sign in first, then each loads the list every {@value #WATCH_EVERY_MS}ms while the others
 *       sign in, 50 at a time. It prints the sign-in time and those loads' p50, p95 and max, and fails when p95 is
 *       {@value #BURST_P95_LIMIT_MS}ms or more. With {@code --editors 0} the program stops there.</li>
 * </ul>
 * Errors are failed requests, sockets that would not open, error answers other than BUSY, refused cells, edits never
 * answered, an acknowledged value missing from the list at the end (a lost edit), and broadcasts a socket never got.
 */
public final class LoadTest {

    static final String PASSWORD = "Passw0rd!load1";
    static final String BIZ = "MG";
    static final int SEED_CHUNK = 2_000;
    static final long EDIT_EVERY_MS = 2_000;
    static final long BUSY_RETRY_MS = 3_000;
    static final long P95_LIMIT_MS = 300;
    static final long WATCH_EVERY_MS = 1_000;
    static final long BURST_P95_LIMIT_MS = 1_000;
    /** How long the end of a run waits for the answers to edits still out (a BUSY answer alone takes 30s). */
    static final Duration DRAIN = Duration.ofSeconds(90);
    static final String USAGE = """
            usage: LoadTest day1 … (the launch rehearsal: see DayOne), LoadTest doc … (a co-edited document: see DocLoad), or
                   LoadTest --base http://host:8080 [--admin login:password] [--setup] [--users 500] [--first-user 1]
                            [--seed 0] [--editors 50] [--duration 120s] [--type SCREEN] [--field fields.menu_path]
                            [--watchers 0]""";

    record Options(URI base, String adminLogin, String adminPassword, boolean setup, int users, int firstUser, int seed,
            int editors, Duration duration, String type, String field, int watchers) {

        static Options parse(String[] args) {
            Map<String, String> a = new HashMap<>();
            boolean setup = false;
            for (int i = 0; i < args.length; i++) {
                String k = args[i];
                if (k.equals("--setup")) {
                    setup = true;
                } else if (k.startsWith("--") && i + 1 < args.length) {
                    a.put(k, args[++i]);
                } else {
                    throw new IllegalArgumentException("unexpected argument: " + k);
                }
            }
            String base = a.remove("--base");
            if (base == null) throw new IllegalArgumentException("--base is required");
            String admin = a.remove("--admin");
            String[] up = admin == null ? new String[] {null, null} : admin.split(":", 2);
            int seed = intOf(a.remove("--seed"), 0);
            if ((setup || seed > 0) && (admin == null || up.length < 2)) {
                throw new IllegalArgumentException("--setup and --seed need --admin login:password");
            }
            var o = new Options(URI.create(base.replaceAll("/+$", "")), up[0], up.length > 1 ? up[1] : null, setup,
                    intOf(a.remove("--users"), 500), intOf(a.remove("--first-user"), 1), seed, intOf(a.remove("--editors"), 50),
                    durationOf(orElse(a.remove("--duration"), "120s")), orElse(a.remove("--type"), "SCREEN"),
                    orElse(a.remove("--field"), "fields.menu_path"), intOf(a.remove("--watchers"), 0));
            if (!a.isEmpty()) throw new IllegalArgumentException("unknown option: " + a.keySet().iterator().next());
            if (o.editors() > o.users()) throw new IllegalArgumentException("--editors cannot exceed --users");
            return o;
        }

        private static int intOf(String s, int otherwise) {
            return s == null ? otherwise : Integer.parseInt(s);
        }

        private static String orElse(String s, String otherwise) {
            return s == null ? otherwise : s;
        }

        private static Duration durationOf(String s) {
            Matcher m = Pattern.compile("(\\d+)(ms|s|m)?").matcher(s);
            if (!m.matches()) throw new IllegalArgumentException("bad duration: " + s);
            long n = Long.parseLong(m.group(1));
            return switch (m.group(2) == null ? "s" : m.group(2)) {
                case "ms" -> Duration.ofMillis(n);
                case "m" -> Duration.ofMinutes(n);
                default -> Duration.ofSeconds(n);
            };
        }
    }

    public static void main(String[] args) {
        if (args.length > 0 && args[0].equals("day1")) {
            DayOne.main(Arrays.copyOfRange(args, 1, args.length));
            return;
        }
        if (args.length > 0 && args[0].equals("doc")) {
            DocLoad.main(Arrays.copyOfRange(args, 1, args.length));
            return;
        }
        Options o;
        try {
            o = Options.parse(args);
        } catch (IllegalArgumentException e) {
            System.err.println(e.getMessage());
            System.err.println(USAGE);
            System.exit(2);
            return;
        }
        boolean pass = new LoadTest(o).run();
        System.exit(pass ? 0 : 1);
    }

    private final Options o;
    private final JsonMapper json = JsonMapper.builder().build();
    private final ExecutorService threads = Executors.newVirtualThreadPerTaskExecutor();
    /** A few clients share the sockets: one selector thread each. */
    private final HttpClient[] http = new HttpClient[Math.max(2, Runtime.getRuntime().availableProcessors())];
    private final AtomicInteger nextHttp = new AtomicInteger();
    private final Stats stats = new Stats();

    LoadTest(Options o) {
        this.o = o;
        for (int i = 0; i < http.length; i++) {
            http[i] = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(10))
                    .executor(threads).build();
        }
    }

    // ---- the run

    boolean run() {
        try {
            String login = o.adminLogin() == null ? login(o.firstUser()) : o.adminLogin();
            Session lead = new Session(login);
            lead.post("/api/auth/login", Map.of("login", login, "password", o.adminLogin() == null ? PASSWORD : o.adminPassword())).ok();
            long project = lead.get("/api/projects").ok().get(0).get("id").asLong();
            long biz = bizId(lead, project);
            if (o.setup()) setup(lead, biz);
            if (o.seed() > 0) seed(lead, project);
            if (o.duration().isZero()) return true; // setup and seed only
            return measure(project, biz);
        } catch (RuntimeException e) {
            System.err.println("load test aborted: " + e.getMessage());
            e.printStackTrace();
            return false;
        } finally {
            threads.shutdownNow();
        }
    }

    private long bizId(Session s, long project) {
        for (JsonNode b : s.get("/api/projects/" + project + "/biz").ok()) {
            if (b.get("code").asString().equals(BIZ)) return b.get("id").asLong();
        }
        throw new IllegalStateException("업무 " + BIZ + " not found in project " + project);
    }

    private List<String> logins() {
        return logins(o.firstUser(), o.users());
    }

    /** The users who sign in before the others and load the list while they do (after the others' numbers). */
    private List<String> watcherLogins() {
        return logins(o.firstUser() + o.users(), o.watchers());
    }

    private static List<String> logins(int first, int n) {
        List<String> out = new ArrayList<>();
        for (int i = 0; i < n; i++) out.add(login(first + i));
        return out;
    }

    private static String login(int n) {
        return String.format("load%03d", n);
    }

    /** Creates the users (or gives existing ones a temporary password), assigns 증거금, and does each first password change. */
    private void setup(Session admin, long biz) {
        Map<String, Long> existing = new HashMap<>();
        for (JsonNode u : admin.get("/api/admin/users").ok()) existing.put(u.get("login").asString(), u.get("id").asLong());
        List<String> all = new ArrayList<>(logins());
        all.addAll(watcherLogins());
        parallel(all, 32, login -> {
            Long id = existing.get(login);
            String temp;
            if (id == null) {
                JsonNode r = admin.post("/api/admin/users", Map.of("login", login, "displayName", "부하 " + login,
                        "department", "부하시험", "role", "BA")).ok();
                id = r.get("id").asLong();
                temp = r.get("tempPassword").asString();
            } else {
                temp = admin.post("/api/admin/users/" + id + "/reset-password", Map.of()).ok().get("tempPassword").asString();
            }
            admin.put("/api/admin/users/" + id + "/biz", Map.of("bizIds", List.of(biz))).ok();
            Session s = new Session(login);
            s.post("/api/auth/login", Map.of("login", login, "password", temp)).ok();
            s.post("/api/auth/password", Map.of("current", temp, "next", PASSWORD)).ok();
            return null;
        });
        log("setup: %d users ready", all.size());
    }

    private void seed(Session s, long project) {
        long t0 = System.nanoTime();
        for (int done = 0; done < o.seed();) {
            int n = Math.min(SEED_CHUNK, o.seed() - done);
            List<Map<String, Object>> creates = new ArrayList<>(n);
            for (int i = 1; i <= n; i++) creates.add(Map.of("type", o.type(), "values", seedValues(done + i)));
            JsonNode r = s.post("/api/projects/" + project + "/batch", Map.of("creates", creates)).ok();
            if (!r.get("rejected").isEmpty()) throw new IllegalStateException("seed batch refused rows: " + r.get("rejected"));
            done += n;
            log("seed: %,d / %,d rows", done, o.seed());
        }
        log("seed: %,d rows in %,d ms", o.seed(), ms(t0));
    }

    /** A row about the size of a real one: SCREEN gets its required fields too. */
    private Map<String, Object> seedValues(int n) {
        Map<String, Object> v = new LinkedHashMap<>();
        v.put("name", String.format("부하 시험 화면 %05d", n));
        v.put("biz", BIZ);
        v.put(o.field(), String.format("증거금>부하시험>메뉴%05d", n));
        if (o.type().equals("SCREEN")) {
            v.put("fields.screen_type", "조회");
            v.put("fields.content", String.format("부하 시험 화면 %05d: 조회 조건을 넣고 결과 목록을 확인한다. 증거금 산출 내역과 변경 이력을 함께 본다.", n));
        }
        return v;
    }

    private boolean measure(long project, long biz) {
        List<Session> watchers = parallel(watcherLogins(), 50, this::signIn);
        AtomicBoolean signingIn = new AtomicBoolean(true);
        LongList loads = new LongList();
        List<CompletableFuture<Void>> watching = new ArrayList<>();
        for (int k = 0; k < watchers.size(); k++) {
            Session w = watchers.get(k);
            long offset = WATCH_EVERY_MS * k / watchers.size();
            watching.add(CompletableFuture.runAsync(() -> watch(w, project, offset, signingIn, loads), threads));
        }
        long t0 = System.nanoTime();
        List<Client> clients = parallel(logins(), 50, login -> new Client(signIn(login), project));
        signingIn.set(false);
        log("signed in %d users in %,d ms", clients.size(), ms(t0));
        watching.forEach(CompletableFuture::join);
        boolean burst = watchers.isEmpty() || burstReport(watchers.size(), loads);
        if (o.editors() == 0) {
            System.out.println(burst ? "PASS" : "FAIL: list loads while signing in: p95 >= " + BURST_P95_LIMIT_MS + " ms");
            return burst && stats.errors.get() == 0;
        }
        long t1 = System.nanoTime();
        parallel(clients, 100, c -> {
            c.open();
            return null;
        });
        log("opened %d sockets (hello, sub, focus) in %,d ms", clients.size(), ms(t1));

        List<Long> rows = new ArrayList<>();
        for (JsonNode it : clients.getFirst().session.get("/api/projects/" + project + "/items?type=" + o.type()).ok().get("items")) {
            if (number(it.get("bizId")) == biz && number(it.get("parentId")) == null) rows.add(it.get("id").asLong());
        }
        if (rows.size() < o.editors()) throw new IllegalStateException("the list has " + rows.size() + " rows of 업무 " + BIZ + "; seed it first");
        List<Editor> editors = new ArrayList<>();
        for (int k = 0; k < o.editors(); k++) {
            List<Long> share = new ArrayList<>();
            for (int i = k; i < rows.size(); i += o.editors()) share.add(rows.get(i));
            editors.add(new Editor(clients.get(k), share, k));
        }
        log("%d editors on %,d rows; running for %ds", editors.size(), rows.size(), o.duration().toSeconds());

        stats.start();
        long end = System.nanoTime() + o.duration().toNanos();
        List<CompletableFuture<Void>> loops = new ArrayList<>();
        for (Editor e : editors) loops.add(CompletableFuture.runAsync(() -> e.loop(end, editors.size()), threads));
        loops.forEach(CompletableFuture::join);
        stats.stop();
        drain(editors);
        sleep(1_000); // the last broadcasts reach the other sockets
        int lost = lostEdits(clients.getFirst().session, project, editors);
        boolean pass = report(clients, editors, lost);
        clients.forEach(Client::close);
        if (!burst) System.out.println("FAIL: list loads while signing in: p95 >= " + BURST_P95_LIMIT_MS + " ms");
        return pass && burst;
    }

    private Session signIn(String login) {
        Session s = new Session(login);
        s.post("/api/auth/login", Map.of("login", login, "password", PASSWORD)).ok();
        return s;
    }

    /** One signed-in user loading the list every {@link #WATCH_EVERY_MS} while the others sign in. */
    private void watch(Session w, long project, long offsetMs, AtomicBoolean signingIn, LongList loads) {
        String path = "/api/projects/" + project + "/items?type=" + o.type();
        sleep(offsetMs);
        long next = System.nanoTime();
        while (signingIn.get()) {
            long t = System.nanoTime();
            w.fetch(path);
            loads.add((System.nanoTime() - t) / 1_000);
            next += TimeUnit.MILLISECONDS.toNanos(WATCH_EVERY_MS);
            long wait = (next - System.nanoTime()) / 1_000_000;
            if (wait > 0) sleep(wait);
        }
    }

    /** The watchers' list loads while the others signed in; false when their p95 reached the bound. */
    private boolean burstReport(int watchers, LongList loads) {
        long[] l = LongList.sorted(List.of(loads));
        System.out.printf("list loads while signing in: %d by %d signed-in users: p50 %.1f ms  p95 %.1f ms  max %.1f ms%n", l.length, watchers,
                pct(l, 50), pct(l, 95), pct(l, 100));
        return l.length > 0 && pct(l, 95) < BURST_P95_LIMIT_MS;
    }

    /** Waits until every edit is answered, or {@link #DRAIN} has passed. */
    private void drain(List<Editor> editors) {
        long until = System.nanoTime() + DRAIN.toNanos();
        while (System.nanoTime() < until && editors.stream().anyMatch(Editor::waiting)) sleep(100);
    }

    /** Acknowledged values that the list does not hold at the end. */
    private int lostEdits(Session s, long project, List<Editor> editors) {
        Map<Long, String> now = new HashMap<>();
        for (JsonNode it : s.get("/api/projects/" + project + "/items?type=" + o.type()).ok().get("items")) {
            JsonNode v = edited(it);
            now.put(it.get("id").asLong(), v == null || v.isNull() ? null : v.asString());
        }
        int lost = 0;
        for (Editor e : editors) {
            for (Map.Entry<Long, Editor.Edit> want : e.acked.entrySet()) {
                String held = now.get(want.getKey());
                if (want.getValue().value().equals(held)) continue;
                lost++;
                stats.error("lost edit: row " + want.getKey() + " holds " + held + ", acked " + want.getValue().value());
            }
        }
        return lost;
    }

    /** The edited field of an item as the server sends it; null when absent. */
    private JsonNode edited(JsonNode item) {
        return o.field().startsWith("fields.") ? item.path("fields").get(o.field().substring("fields.".length())) : item.get(o.field());
    }

    private boolean report(List<Client> clients, List<Editor> editors, int lost) {
        int connected = (int) clients.stream().filter(Client::connected).count();
        long acked = editors.stream().mapToLong(e -> e.ackedCount.get()).sum();
        long unanswered = editors.stream().mapToLong(e -> e.pending.size()).sum();
        long missing = 0;
        for (Client c : clients) if (c.connected()) missing += Math.max(0, acked - c.receipts.get());
        if (unanswered > 0) stats.error(unanswered + " edits never answered");
        if (missing > 0) stats.error(missing + " broadcasts never received");
        long[] lat = stats.latencies(clients);
        long[] waits = stats.waits(editors);
        double secs = stats.seconds();

        System.out.println();
        System.out.printf("connected        %d of %d%n", connected, o.users());
        System.out.printf("disconnects      %d%n", stats.disconnects.get());
        System.out.printf("errors           %d%n", stats.errors.get());
        System.out.printf("edits sent       %d (acked %d, busy answers %d, resent %d, lost %d)%n", stats.sent.get(), acked,
                stats.busy.get(), stats.resent.get(), lost);
        System.out.printf("propagation      p50 %.1f ms  p95 %.1f ms  p99 %.1f ms  max %.1f ms  (%,d receipts)%n",
                pct(lat, 50), pct(lat, 95), pct(lat, 99), pct(lat, 100), lat.length);
        System.out.printf("edit ack wait    p50 %.1f ms  p95 %.1f ms  max %.1f ms%n", pct(waits, 50), pct(waits, 95), pct(waits, 100));
        long[] reloads = LongList.sorted(clients.stream().map(c -> c.reloads).toList());
        if (reloads.length > 0) {
            System.out.printf("list reloads     %d: p50 %.1f ms  p95 %.1f ms  max %.1f ms%n", reloads.length, pct(reloads, 50), pct(reloads, 95),
                    pct(reloads, 100));
        }
        System.out.printf("ws received      %.2f MB/s in all over %.0fs: %s%n", stats.bytes() / secs / 1e6, secs, stats.byType(secs));
        stats.errorSamples.forEach(e -> System.out.println("  error: " + e));

        List<String> fails = new ArrayList<>();
        if (connected < o.users()) fails.add("connected " + connected + " < " + o.users());
        if (stats.errors.get() > 0) fails.add("errors " + stats.errors.get() + " > 0");
        if (lat.length == 0 || pct(lat, 95) >= P95_LIMIT_MS) fails.add("p95 " + pct(lat, 95) + " ms >= " + P95_LIMIT_MS + " ms");
        System.out.println(fails.isEmpty() ? "PASS" : "FAIL: " + String.join(", ", fails));
        return fails.isEmpty();
    }

    /** Microseconds in, milliseconds out; p100 is the maximum. */
    private static double pct(long[] sorted, int p) {
        if (sorted.length == 0) return Double.NaN;
        int i = (int) Math.ceil(p / 100.0 * sorted.length) - 1;
        return sorted[Math.clamp(i, 0, sorted.length - 1)] / 1000.0;
    }

    // ---- one user's socket

    /** One signed-in user's socket on the list. Its messages arrive one at a time. */
    final class Client implements WebSocket.Listener {
        final Session session;
        final long project;
        final AtomicInteger receipts = new AtomicInteger();
        /** Microseconds from the embedded send time to receipt, one per change received. */
        private final LongList latencies = new LongList();
        /** Microseconds each reload of the list took. */
        private final LongList reloads = new LongList();
        private boolean fetching;
        private boolean fetchAgain;
        private final StringBuilder part = new StringBuilder();
        private final CompletableFuture<Void> hello = new CompletableFuture<>();
        private final ConcurrentLinkedQueue<CompletableFuture<Void>> pongs = new ConcurrentLinkedQueue<>();
        private final HttpClient client = http[Math.floorMod(nextHttp.getAndIncrement(), http.length)];
        private volatile WebSocket ws;
        private volatile Editor editor;
        private volatile boolean closing;
        private volatile boolean closed;
        private CompletableFuture<WebSocket> sending;

        Client(Session session, long project) {
            this.session = session;
            this.project = project;
        }

        void open() {
            String url = o.base().toString().replaceFirst("^http", "ws") + "/ws";
            ws = client.newWebSocketBuilder().header("Cookie", session.cookieHeader()).header("Origin", o.base().toString())
                    .connectTimeout(Duration.ofSeconds(10)).buildAsync(URI.create(url), this).orTimeout(30, TimeUnit.SECONDS).join();
            synchronized (this) {
                sending = CompletableFuture.completedFuture(ws);
            }
            send(Map.of("t", "hello", "build", "loadtest"));
            hello.orTimeout(30, TimeUnit.SECONDS).join();
            send(list("sub"));
            barrier();
            Map<String, Object> focus = list("focus");
            focus.put("item", null);
            focus.put("field", null);
            send(focus);
        }

        boolean connected() {
            return hello.isDone() && !closed;
        }

        Map<String, Object> list(String t) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("t", t);
            m.put("project", project);
            m.put("type", o.type());
            m.put("parent", null);
            return m;
        }

        /** In order: the next send starts when the one before it is done. */
        synchronized void send(Map<String, Object> m) {
            String text = json.writeValueAsString(m);
            sending = sending.thenCompose(w -> w.sendText(text, true));
        }

        /** Resolves once the server has handled everything sent before (a socket's messages are handled in order). */
        void barrier() {
            var pong = new CompletableFuture<Void>();
            pongs.add(pong);
            send(Map.of("t", "ping"));
            pong.orTimeout(30, TimeUnit.SECONDS).join();
        }

        void close() {
            closing = true;
            WebSocket w = ws;
            if (w != null && !closed) w.sendClose(WebSocket.NORMAL_CLOSURE, "done").orTimeout(5, TimeUnit.SECONDS).exceptionally(e -> null).join();
        }

        @Override
        public void onOpen(WebSocket webSocket) {
            webSocket.request(Long.MAX_VALUE);
        }

        @Override
        public java.util.concurrent.CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
            part.append(data);
            if (last) {
                String text = part.toString();
                part.setLength(0);
                try {
                    handle(text);
                } catch (RuntimeException e) {
                    stats.error("message handling failed: " + e);
                }
            }
            return null;
        }

        private void handle(String text) {
            long receivedAt = epochNanos();
            String t = typeOf(text);
            stats.received(t, utf8Length(text));
            switch (t) {
                case "presence" -> {} // counted only
                case "items" -> changes(json.readTree(text), receivedAt);
                case "reload" -> refetch();
                case "hello" -> hello.complete(null);
                case "pong" -> {
                    CompletableFuture<Void> p = pongs.poll();
                    if (p != null) p.complete(null);
                }
                case "ack" -> {
                    JsonNode m = json.readTree(text);
                    Editor e = editor;
                    if (e != null) e.acked(m.get("op").asString(), m.path("rejected"));
                }
                case "error" -> {
                    JsonNode m = json.readTree(text);
                    JsonNode opNode = m.get("op");
                    String op = opNode == null || opNode.isNull() ? null : opNode.asString();
                    Editor e = editor;
                    if (op != null && e != null) e.failed(op, m.get("code").asString(), m.path("message").asString());
                    else stats.error(session.login + ": " + text);
                }
                default -> {}
            }
        }

        private void changes(JsonNode m, long receivedAt) {
            for (JsonNode it : m.path("items")) {
                JsonNode v = edited(it);
                if (v == null || !v.isString() || !v.asString().startsWith("lt:")) continue;
                String[] parts = v.asString().split(":");
                long sentAt = Long.parseLong(parts[1]);
                if (sentAt < stats.startedEpochNanos) continue; // an earlier run's value
                receipts.incrementAndGet();
                latencies.add((receivedAt - sentAt) / 1_000);
            }
        }

        /** As the web client does on {@code reload}: the whole list again, at once; one more if a reload came meanwhile. */
        private synchronized void refetch() {
            if (fetching) {
                fetchAgain = true;
                return;
            }
            fetching = true;
            threads.execute(() -> {
                while (true) {
                    long t0 = System.nanoTime();
                    session.fetch("/api/projects/" + project + "/items?type=" + o.type());
                    reloads.add((System.nanoTime() - t0) / 1_000);
                    synchronized (this) {
                        if (!fetchAgain) {
                            fetching = false;
                            return;
                        }
                        fetchAgain = false;
                    }
                }
            });
        }

        @Override
        public java.util.concurrent.CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
            gone("closed " + statusCode + " " + reason);
            return null;
        }

        @Override
        public void onError(WebSocket webSocket, Throwable error) {
            gone("failed: " + error);
        }

        private void gone(String why) {
            if (closed) return;
            closed = true;
            if (!closing) {
                stats.disconnects.incrementAndGet();
                stats.error("socket of " + session.login + " " + why);
            }
        }
    }

    // ---- one editing user

    /** Edits its own share of the rows, so the value each row should hold at the end is known. */
    final class Editor {
        /** {@code seq} counts this editor's edits in the order they were sent. */
        record Edit(long seq, long row, String value, long firstSentNanos) {}

        final Client client;
        final List<Long> rows;
        final Random random;
        final Map<String, Edit> pending = new ConcurrentHashMap<>();
        /** Per row: the op last sent, and the latest-sent edit the server acknowledged. */
        final Map<Long, String> lastOp = new ConcurrentHashMap<>();
        final Map<Long, Edit> acked = new ConcurrentHashMap<>();
        final AtomicInteger ackedCount = new AtomicInteger();
        final LongList waits = new LongList();
        private final int index;
        private long seq;

        Editor(Client client, List<Long> rows, int index) {
            this.client = client;
            this.rows = rows;
            this.index = index;
            this.random = new Random(index);
            client.editor = this;
        }

        boolean waiting() {
            return !pending.isEmpty();
        }

        /** Every {@link #EDIT_EVERY_MS}, starting at this editor's slot so the edits spread over the interval. */
        void loop(long endNanos, int editors) {
            long next = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(EDIT_EVERY_MS * index / editors);
            while (next < endNanos) {
                long wait = next - System.nanoTime();
                if (wait > 0) sleep(TimeUnit.NANOSECONDS.toMillis(wait));
                edit();
                next += TimeUnit.MILLISECONDS.toNanos(EDIT_EVERY_MS);
            }
        }

        private void edit() {
            long row = rows.get(random.nextInt(rows.size()));
            Map<String, Object> focus = client.list("focus");
            focus.put("item", row);
            focus.put("field", o.field());
            client.send(focus);
            String op = UUID.randomUUID().toString();
            String value = "lt:" + epochNanos() + ":" + client.session.userId;
            pending.put(op, new Edit(++seq, row, value, System.nanoTime()));
            lastOp.put(row, op);
            send(op, row, value);
            stats.sent.incrementAndGet();
        }

        private void send(String op, long row, String value) {
            Map<String, Object> batch = Map.of("edits", List.of(Map.of("itemId", row, "field", o.field(), "value", value)));
            client.send(Map.of("t", "batch", "op", op, "project", client.project, "batch", batch));
        }

        void acked(String op, JsonNode rejected) {
            Edit e = pending.remove(op);
            if (e == null) return;
            waits.add((System.nanoTime() - e.firstSentNanos()) / 1_000);
            if (!rejected.isEmpty()) {
                stats.error(client.session.login + ": refused " + rejected);
                return;
            }
            ackedCount.incrementAndGet();
            acked.merge(e.row(), e, (had, now) -> now.seq() > had.seq() ? now : had);
        }

        void failed(String op, String code, String message) {
            Edit e = pending.get(op);
            if (e == null) return;
            if (!"BUSY".equals(code)) {
                pending.remove(op);
                stats.error(client.session.login + ": " + code + " " + message);
                return;
            }
            stats.busy.incrementAndGet();
            if (!op.equals(lastOp.get(e.row()))) { // a later edit of the row went out after it: an older value must not land last
                pending.remove(op);
                return;
            }
            threads.execute(() -> {
                sleep(BUSY_RETRY_MS);
                stats.resent.incrementAndGet();
                send(op, e.row(), e.value());
            });
        }
    }

    // ---- HTTP

    /** One user's cookies over the shared clients; sends the CSRF header like the web app does. */
    final class Session {
        final String login;
        volatile long userId;
        private final Map<String, String> cookies = new ConcurrentHashMap<>();
        private final HttpClient client = http[Math.floorMod(nextHttp.getAndIncrement(), http.length)];

        Session(String login) {
            this.login = login;
        }

        Response get(String path) {
            return send("GET", path, null);
        }

        Response post(String path, Object body) {
            return send("POST", path, body);
        }

        Response put(String path, Object body) {
            return send("PUT", path, body);
        }

        /** A GET read to its end and dropped, gzip-encoded as a browser asks for it; an answer other than 200 is an error. */
        void fetch(String path) {
            var b = HttpRequest.newBuilder(URI.create(o.base() + path)).timeout(Duration.ofSeconds(120)).GET()
                    .header("Accept", "application/json").header("Accept-Encoding", "gzip").header("Cookie", cookieHeader());
            try {
                int status = client.send(b.build(), HttpResponse.BodyHandlers.discarding()).statusCode();
                if (status != 200) stats.error("GET " + path + " answered " + status);
            } catch (java.io.IOException e) {
                stats.error("GET " + path + ": " + e);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }

        String cookieHeader() {
            StringBuilder b = new StringBuilder();
            cookies.forEach((k, v) -> b.append(b.isEmpty() ? "" : "; ").append(k).append('=').append(v));
            return b.toString();
        }

        private Response send(String method, String path, Object body) {
            if (!method.equals("GET") && !cookies.containsKey("XSRF-TOKEN")) exchange("GET", "/actuator/health", null);
            Response r = exchange(method, path, body);
            if (path.equals("/api/auth/login") && r.status() == 200) userId = r.json().path("user").path("id").asLong();
            return r;
        }

        private Response exchange(String method, String path, Object body) {
            var b = HttpRequest.newBuilder(URI.create(o.base() + path)).timeout(Duration.ofSeconds(120))
                    .method(method, body == null ? HttpRequest.BodyPublishers.noBody()
                            : HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)))
                    .header("Accept", "application/json").header("Content-Type", "application/json");
            if (!cookies.isEmpty()) b.header("Cookie", cookieHeader());
            String token = cookies.get("XSRF-TOKEN");
            if (token != null) b.header("X-XSRF-TOKEN", token);
            try {
                HttpResponse<byte[]> res = client.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
                for (String c : res.headers().allValues("set-cookie")) keep(c);
                byte[] bytes = res.body();
                JsonNode node = bytes.length > 0 && (bytes[0] == '{' || bytes[0] == '[') ? json.readTree(bytes) : json.missingNode();
                return new Response(method + " " + path, res.statusCode(), node);
            } catch (java.io.IOException e) {
                stats.error(method + " " + path + ": " + e);
                throw new IllegalStateException(method + " " + path + " failed", e);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(e);
            }
        }

        private void keep(String setCookie) {
            String pair = setCookie.split(";", 2)[0];
            int eq = pair.indexOf('=');
            if (eq <= 0) return;
            String name = pair.substring(0, eq).trim();
            String value = pair.substring(eq + 1).trim();
            if (value.isEmpty() || setCookie.toLowerCase().contains("max-age=0")) cookies.remove(name);
            else cookies.put(name, value);
        }
    }

    record Response(String what, int status, JsonNode json) {
        JsonNode ok() {
            if (status / 100 != 2) throw new IllegalStateException(what + " answered " + status + " " + json);
            return json;
        }
    }

    // ---- numbers

    final class Stats {
        final AtomicInteger disconnects = new AtomicInteger();
        final AtomicInteger errors = new AtomicInteger();
        final AtomicInteger sent = new AtomicInteger();
        final AtomicInteger busy = new AtomicInteger();
        final AtomicInteger resent = new AtomicInteger();
        final ConcurrentLinkedQueue<String> errorSamples = new ConcurrentLinkedQueue<>();
        private final Map<String, LongAdder> bytesByType = new ConcurrentHashMap<>();
        private volatile boolean counting;
        private volatile long startedEpochNanos = Long.MAX_VALUE;
        private long startNanos;
        private long stopNanos;

        void start() {
            startNanos = System.nanoTime();
            startedEpochNanos = epochNanos();
            counting = true;
        }

        void stop() {
            counting = false;
            stopNanos = System.nanoTime();
        }

        double seconds() {
            return (stopNanos - startNanos) / 1e9;
        }

        void error(String what) {
            errors.incrementAndGet();
            if (errorSamples.size() < 20) errorSamples.add(what);
        }

        /** Payload bytes the server sent, by message type, while the edits run. */
        void received(String type, int bytes) {
            if (counting) bytesByType.computeIfAbsent(type, k -> new LongAdder()).add(bytes);
        }

        long bytes() {
            return bytesByType.values().stream().mapToLong(LongAdder::sum).sum();
        }

        String byType(double secs) {
            List<String> out = new ArrayList<>();
            bytesByType.entrySet().stream().sorted(Map.Entry.comparingByKey())
                    .forEach(e -> out.add(String.format("%s %.3f MB/s", e.getKey(), e.getValue().sum() / secs / 1e6)));
            return String.join(", ", out);
        }

        long[] latencies(List<Client> clients) {
            return LongList.sorted(clients.stream().map(c -> c.latencies).toList());
        }

        long[] waits(List<Editor> editors) {
            return LongList.sorted(editors.stream().map(e -> e.waits).toList());
        }
    }

    /** A growable array of longs, written by one thread at a time. */
    static final class LongList {
        private long[] values = new long[256];
        private int size;

        synchronized void add(long v) {
            if (size == values.length) values = Arrays.copyOf(values, size * 2);
            values[size++] = v;
        }

        synchronized long[] toArray() {
            return Arrays.copyOf(values, size);
        }

        static long[] sorted(List<LongList> lists) {
            long[] all = lists.stream().map(LongList::toArray).flatMapToLong(Arrays::stream).toArray();
            Arrays.sort(all);
            return all;
        }
    }

    // ---- helpers

    /** Runs {@code work} for every input on virtual threads, at most {@code atOnce} at a time; results in input order. */
    private <T, R> List<R> parallel(List<T> inputs, int atOnce, Function<T, R> work) {
        Semaphore gate = new Semaphore(atOnce);
        List<CompletableFuture<R>> futures = new ArrayList<>();
        for (T in : inputs) {
            futures.add(CompletableFuture.supplyAsync(() -> {
                gate.acquireUninterruptibly();
                try {
                    return work.apply(in);
                } finally {
                    gate.release();
                }
            }, threads));
        }
        List<R> out = new ArrayList<>();
        for (CompletableFuture<R> f : futures) out.add(f.join());
        return out;
    }

    private static Long number(JsonNode n) {
        return n == null || !n.isNumber() ? null : n.asLong();
    }

    /** The {@code t} of a server message: the server writes it first ({@code {"t":"items",…}}). */
    static String typeOf(String text) {
        if (!text.startsWith("{\"t\":\"")) return "?";
        int end = text.indexOf('"', 6);
        return end < 0 ? "?" : text.substring(6, end);
    }

    static int utf8Length(CharSequence s) {
        int n = 0;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c < 0x80) n++;
            else if (c < 0x800) n += 2;
            else if (Character.isHighSurrogate(c)) {
                n += 4;
                i++;
            } else n += 3;
        }
        return n;
    }

    static long epochNanos() {
        Instant now = Instant.now();
        return now.getEpochSecond() * 1_000_000_000L + now.getNano();
    }

    private static long ms(long sinceNanos) {
        return (System.nanoTime() - sinceNanos) / 1_000_000;
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }

    private static void log(String format, Object... args) {
        System.out.printf("[%tT] %s%n", System.currentTimeMillis(), String.format(format, args));
    }
}
