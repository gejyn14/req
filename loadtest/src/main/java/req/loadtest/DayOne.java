package req.loadtest;

import java.net.URI;
import java.nio.file.Path;
import java.time.Duration;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;
import tools.jackson.databind.JsonNode;

/**
 * The launch rehearsal (docs/perf/phase2.md, 출시 시험): all 500 people's first morning on U1's 50,050-item project.
 *
 * <p>{@code --setup} (once per database) makes project {@value #PROJECT} with 10 업무 and 3 현행 시스템, and the cast: 200
 * 현업, 100 BA, 150 developers, 40 viewers and 10 admins, each but an admin in one 업무. Every item is created over the API
 * by the person who owns it: a 현업 요구사항 by its 현업, a BA 요구사항 by a BA of its 업무, a 산출물 and its children by a
 * developer of its 업무. The admin adds the 146,000 links after 950 현업 요구사항 are submitted, so the 900 with a BA
 * 요구사항 go to 분석중. Then BAs ask for 300 confirmations.
 *
 * <p>The run ({@code --duration}, default 10 minutes): everyone signs in over the first {@code --signin} (2 minutes),
 * loads {@code /home}, opens a socket and asks the bell for its count (again after every reconnect). Then:
 * <ul>
 *   <li>50 BAs edit, one edit every {@value #EDIT_EVERY_MS} ms each: 25 BA 요구사항 and 25 신규 테이블, each its own share
 *       of rows in turn. The 25 on BA 요구사항 each ask for one confirmation at some point.</li>
 *   <li>150 현업 open what waits for them in 확인 대기 and answer 확인 (4 in 5) or 보완요청.</li>
 *   <li>The other 50 BAs keep the 현업 요구사항 list open; each asked for some of the 300 confirmations.</li>
 *   <li>100 developers open the 프로그램 or 테이블 list, open the 명세 of items they own, clear 영향확인 groups from the
 *       bell, and now and then move to the other list.</li>
 *   <li>Everyone on the home reads it again on every bell push, as the web app does. One admin takes a 기준선 halfway.</li>
 * </ul>
 * It prints each timing's p50, p95, p99 and max, what the server and its database were doing, and each bound, and exits 1
 * when a bound fails. An edit carries its send time ({@code lt:<System.nanoTime()>:<user>} as the row's name), so every
 * socket that gets it knows how long it took; the same time, kept by item, times the 영향확인 and change notes it causes.
 */
final class DayOne {

    static final String PROJECT = "DAY1";
    static final String PASSWORD = "Passw0rd!day1";
    static final long EDIT_EVERY_MS = 3_000;
    static final long BUSY_RETRY_MS = 3_000;
    /** web/src/home/reloadGate.ts RELOAD_GAP_MS: the home reloads this long after a push, and at most this often. */
    static final long RELOAD_GAP_MS = 2_000;
    static final String REFLECTED = "반영완료";

    /** Who is who: the login prefix and how many of each. */
    enum Role {
        BUSINESS("d1biz", 200), BA("d1ba", 100), DEV("d1dev", 150), VIEWER("d1view", 40), ADMIN("d1adm", 10);

        final String prefix;
        final int size;

        Role(String prefix, int size) {
            this.prefix = prefix;
            this.size = size;
        }
    }

    /** One of the cast. Everyone but an admin works in 업무 {@code n % 10}. */
    record Person(Role role, int n) {
        String login() {
            return role.prefix + String.format("%03d", n);
        }

        int biz() {
            return n % 10;
        }

        static List<Person> cast() {
            List<Person> out = new ArrayList<>();
            for (Role r : Role.values()) for (int n = 0; n < r.size; n++) out.add(new Person(r, n));
            return out;
        }
    }

    /** The BA 요구사항 with a round open at the start: each refines one 현업 요구사항, whose 현업 answers it. */
    static boolean openRound(int baIndex) {
        return baIndex >= 200 && baIndex < 350 || baIndex >= 400 && baIndex < 550;
    }

    /**
     * Who creates and owns a top-level item of the seed. A 현업 요구사항's 현업 and a 산출물's developer share its 업무
     * ({@code index % 10}); a BA 요구사항 with an open round belongs to a BA who keeps the 현업 요구사항 list open.
     */
    static Person creator(SeedPlan.Ref top) {
        int i = top.index();
        return switch (top.type()) {
            case "GOAL" -> new Person(Role.ADMIN, 0);
            case "BIZ_REQ" -> new Person(Role.BUSINESS, i % 200);
            case "BA_REQ" -> new Person(Role.BA, (openRound(i) ? 50 : 0) + i % 10 + 10 * (i / 10 % 5));
            default -> new Person(Role.DEV, i % 10 + 10 * (i / 10 % 15));
        };
    }

    // ---- options

    record Options(URI base, String adminLogin, String adminPassword, boolean setup, Duration duration, Duration signIn, String db, Path out,
            Path world, Path plan, boolean setupDocs, String probe, Duration restartAt, String restart) {

        static Options parse(String[] args) {
            Map<String, String> a = new HashMap<>();
            boolean setup = false, setupDocs = false;
            for (int i = 0; i < args.length; i++) {
                if (args[i].equals("--setup")) setup = true;
                else if (args[i].equals("--setup-docs")) setupDocs = true;
                else if (args[i].startsWith("--") && i + 1 < args.length) a.put(args[i], args[++i]);
                else throw new IllegalArgumentException("unexpected argument: " + args[i]);
            }
            String base = a.remove("--base");
            String admin = a.remove("--admin");
            if (base == null || admin == null || !admin.contains(":")) throw new IllegalArgumentException("--base and --admin login:password are required");
            String[] up = admin.split(":", 2);
            String out = a.remove("--out");
            String world = a.remove("--world");
            String plan = a.remove("--plan");
            var o = new Options(URI.create(base.replaceAll("/+$", "")), up[0], up[1], setup, duration(a.remove("--duration"), "10m"),
                    duration(a.remove("--signin"), "120s"), a.remove("--db"), out == null ? null : Path.of(out), world == null ? null : Path.of(world),
                    plan == null ? null : Path.of(plan), setupDocs, a.remove("--probe"), a.containsKey("--restart-at") ? duration(a.remove("--restart-at"), null) : null,
                    a.remove("--restart"));
            if (!a.isEmpty()) throw new IllegalArgumentException("unknown option: " + a.keySet().iterator().next());
            if (setupDocs && o.plan() == null) throw new IllegalArgumentException("--setup-docs needs --plan");
            if ((o.restartAt() == null) != (o.restart() == null)) throw new IllegalArgumentException("--restart-at and --restart go together");
            return o;
        }

        private static Duration duration(String s, String otherwise) {
            String v = s == null ? otherwise : s;
            var m = java.util.regex.Pattern.compile("(\\d+)(ms|s|m)?").matcher(v);
            if (!m.matches()) throw new IllegalArgumentException("bad duration: " + v);
            long n = Long.parseLong(m.group(1));
            return switch (m.group(2) == null ? "s" : m.group(2)) {
                case "ms" -> Duration.ofMillis(n);
                case "m" -> Duration.ofMinutes(n);
                default -> Duration.ofSeconds(n);
            };
        }
    }

    static final String USAGE = """
            usage: LoadTest day1 --base http://host:8080 --admin login:password [--setup] [--world world.json] [--setup-docs]
                                 [--plan plan.bin] [--duration 10m] [--signin 120s] [--db postgresql://user:password@host:port/db]
                                 [--out dir] [--probe "command run once sign-in ends"] [--restart-at 6m --restart "command"]
              --setup        once per database: DayOne's project, then R1's additions (DayAdditions); a step already done is skipped
              --world        writes the ids the document generator needs (web/src/doc/rehearsalDay.test.ts)
              --setup-docs   writes each document's content from the generator's --plan, as its owner
              --plan         the generator's plan: the run's documents and drawings, and R1's other people (DayMorning)
              --probe        the browser probes: run once sign-in ends, with R1_PROBE naming a JSON file of the ids they need
              --restart      the restart drill: run at --restart-at; it restarts the server and returns once it is up""";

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
        boolean pass;
        Client client = new Client(o.base(), new Recorder());
        try {
            pass = new DayOne(o, client).run();
        } catch (RuntimeException e) {
            System.err.println("rehearsal aborted: " + e.getMessage());
            e.printStackTrace();
            pass = false;
        } finally {
            client.close();
        }
        System.exit(pass ? 0 : 1);
    }

    private final Options o;
    private final Client client;
    private final Recorder rec;

    DayOne(Options o, Client client) {
        this.o = o;
        this.client = client;
        this.rec = client.rec;
    }

    boolean run() {
        Client.Session admin = client.session(o.adminLogin());
        admin.post("/api/auth/login", Map.of("login", o.adminLogin(), "password", o.adminPassword())).ok();
        if (o.setup()) new Setup(admin).run();
        if (o.world() != null) additions(admin).writeWorld(o.world(), (int) Math.max(o.duration().toSeconds(), 2_100));
        DayPlan plan = o.plan() == null ? null : DayPlan.read(o.plan(), client.json);
        if (o.setupDocs()) new DayDocs.Setup(this, client, admin, World.projectId(admin), plan).run();
        if (o.duration().isZero()) return true;
        return new Run(World.load(admin, client), plan, admin).run();
    }

    DayAdditions additions(Client.Session admin) {
        long project = World.projectId(admin);
        long[] biz = new long[10];
        for (JsonNode b : admin.get("/api/projects/" + project + "/biz").ok()) biz[Integer.parseInt(b.get("code").asString().substring(1))] = b.get("id").asLong();
        return new DayAdditions(this, client, admin, project, biz);
    }

    static void log(String format, Object... args) {
        System.out.printf("[%tT] %s%n", System.currentTimeMillis(), String.format(format, args));
    }

    /** Runs {@code work} for every input on virtual threads, at most {@code atOnce} at a time; results in input order. */
    <T, R> List<R> parallel(List<T> inputs, int atOnce, Function<T, R> work) {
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
            }, client.threads));
        }
        List<R> out = new ArrayList<>();
        for (CompletableFuture<R> f : futures) out.add(f.join());
        return out;
    }

    static void sleep(long ms) {
        if (ms <= 0) return;
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }

    // ---- setup

    /** The 업무 whose 화면 have no 화면 내용 (U1's seed writes one anyway; the API refuses a hidden field). */
    static final int HIDES_SCREEN_CONTENT = 1;

    /** Once per database: the project, the cast and U1's seed, created over the API as its people would. */
    final class Setup {
        private final Client.Session admin;
        private long project;
        private final long[] biz = new long[10];
        private final long[] systems = new long[3];
        private final Map<String, Client.Session> sessions = new ConcurrentHashMap<>();
        private final Map<SeedPlan.Ref, Long> ids = new ConcurrentHashMap<>();

        Setup(Client.Session admin) {
            this.admin = admin;
        }

        void run() {
            long existing = World.projectId(admin);
            if (existing >= 0) {
                log("setup: project %s exists (%d); only R1's additions that are missing are made", PROJECT, existing);
                additions(admin).run();
                return;
            }
            long t0 = System.nanoTime();
            project = admin.post("/api/admin/projects", Map.of("code", PROJECT, "name", "부하 시험")).ok().get("id").asLong();
            for (int i = 0; i < biz.length; i++) {
                biz[i] = admin.post("/api/admin/projects/" + project + "/biz", Map.of("code", "B" + i, "name", "업무 " + i)).ok().get("id").asLong();
            }
            for (int i = 0; i < systems.length; i++) {
                systems[i] = admin.post("/api/admin/projects/" + project + "/systems", Map.of("name", "현행 시스템 " + i)).ok().get("id").asLong();
            }
            admin.put("/api/admin/projects/" + project + "/templates/SCREEN/hidden", Map.of("bizId", biz[HIDES_SCREEN_CONTENT], "keys", List.of("content"))).ok();
            admin.post("/api/projects/" + project + "/templates/PROGRAM/biz-fields?biz=" + biz[2],
                    Map.of("label", "배치 주기", "type", "TEXT", "options", Map.of(), "required", true)).ok();
            log("setup: project %d, 10 업무, 3 현행 시스템", project);
            users();
            log("setup: %d users in %,d ms", sessions.size(), ms(t0));
            SeedPlan plan = SeedPlan.build();
            long t1 = System.nanoTime();
            create(plan.top);
            log("setup: %,d top-level items in %,d ms", plan.top.size(), ms(t1));
            long t2 = System.nanoTime();
            create(plan.children);
            log("setup: %,d children in %,d ms", plan.children.size(), ms(t2));
            submit();
            links(plan.links);
            waitForAnalysis();
            rounds();
            firstBaseline();
            log("setup: done in %,d s", ms(t0) / 1000);
            new DayAdditions(DayOne.this, client, admin, project, biz).run();
        }

        /** Creates each user, or gives an existing one a temporary password, then does the first password change. */
        private void users() {
            Map<String, Long> existing = new HashMap<>();
            for (JsonNode u : admin.get("/api/admin/users").ok()) existing.put(u.get("login").asString(), u.get("id").asLong());
            parallel(Person.cast(), 32, p -> {
                Long id = existing.get(p.login());
                String temp;
                if (id == null) {
                    JsonNode r = admin.post("/api/admin/users", Map.of("login", p.login(), "displayName", "부하 시험 " + p.login(), "department", "부하 시험",
                            "role", p.role().name())).ok();
                    id = r.get("id").asLong();
                    temp = r.get("tempPassword").asString();
                } else {
                    temp = admin.post("/api/admin/users/" + id + "/reset-password", Map.of()).ok().get("tempPassword").asString();
                }
                if (p.role() != Role.ADMIN) admin.put("/api/admin/users/" + id + "/biz", Map.of("bizIds", List.of(biz[p.biz()]))).ok();
                Client.Session s = client.session(p.login());
                s.post("/api/auth/login", Map.of("login", p.login(), "password", temp)).ok();
                s.post("/api/auth/password", Map.of("current", temp, "next", PASSWORD)).ok();
                sessions.put(p.login(), s);
                return null;
            });
        }

        private Client.Session as(Person p) {
            return sessions.get(p.login());
        }

        private Person creatorOf(SeedPlan.Node n) {
            return creator(n.parent() == null ? n.ref() : n.parent());
        }

        /** One batch per creator, a few at a time; a create the server refuses stops the setup. */
        private void create(List<SeedPlan.Node> nodes) {
            Map<Person, List<SeedPlan.Node>> byCreator = new LinkedHashMap<>();
            for (SeedPlan.Node n : nodes) byCreator.computeIfAbsent(creatorOf(n), k -> new ArrayList<>()).add(n);
            parallel(new ArrayList<>(byCreator.entrySet()), 8, e -> {
                Client.Session s = as(e.getKey());
                List<Map<String, Object>> creates = new ArrayList<>();
                for (SeedPlan.Node n : e.getValue()) creates.add(create(n, e.getKey().role() == Role.ADMIN ? null : s.userId));
                JsonNode r = s.post("/api/projects/" + project + "/batch", Map.of("creates", creates)).ok();
                if (!r.path("rejected").isEmpty()) throw new IllegalStateException(s.login + ": the batch refused rows: " + r.get("rejected"));
                JsonNode created = r.get("createdIds");
                for (int i = 0; i < e.getValue().size(); i++) ids.put(e.getValue().get(i).ref(), created.get(i).asLong());
                return null;
            });
        }

        private Map<String, Object> create(SeedPlan.Node n, Long owner) {
            Map<String, Object> v = new LinkedHashMap<>();
            v.put("code", n.code());
            v.put("name", n.name());
            v.put("biz", biz[n.biz()]);
            if (n.system() >= 0) v.put("system", systems[n.system()]);
            boolean requirement = n.parent() == null && List.of("GOAL", "BIZ_REQ", "BA_REQ").contains(n.ref().type());
            if (!requirement) v.put("origin", n.isNew() ? "NEW" : "CURRENT");
            if (owner != null) v.put("owner", owner);
            boolean hidden = n.ref().type().equals("SCREEN") && n.biz() == HIDES_SCREEN_CONTENT;
            n.fields().forEach((k, value) -> {
                if (!(hidden && k.equals("content"))) v.put("fields." + k, value);
            });
            Map<String, Object> c = new LinkedHashMap<>();
            c.put("type", n.ref().type());
            if (n.parent() != null) c.put("parentId", ids.get(n.parent()));
            c.put("values", v);
            return c;
        }

        /** 현업 요구사항 0 to 949 go to 제출 by their 현업, before their links, so a REFINES link moves them to 분석중. */
        private void submit() {
            long t0 = System.nanoTime();
            List<Integer> idx = new ArrayList<>();
            for (int i = 0; i < 950; i++) idx.add(i);
            parallel(idx, 16, i -> {
                SeedPlan.Ref ref = new SeedPlan.Ref("BIZ_REQ", i);
                as(creator(ref)).post("/api/items/" + ids.get(ref) + "/flow", Map.of("action", "SUBMIT")).ok();
                return null;
            });
            log("setup: 950 현업 요구사항 submitted in %,d ms", ms(t0));
        }

        /** The admin adds every link. A reversed duplicate of an ERD 관계 is refused, as the seed does not check for one. */
        private void links(List<SeedPlan.Link> links) {
            long t0 = System.nanoTime();
            List<Client.Session> admins = new ArrayList<>();
            for (int i = 0; i < 8; i++) {
                Client.Session a = client.session(o.adminLogin());
                a.post("/api/auth/login", Map.of("login", o.adminLogin(), "password", o.adminPassword())).ok();
                admins.add(a);
            }
            AtomicInteger done = new AtomicInteger(), refused = new AtomicInteger();
            parallel(links, 48, l -> {
                Client.Session a = admins.get(Math.floorMod(l.hashCode(), admins.size()));
                Client.Res r = a.post("/api/links", Map.of("type", l.type(), "fromId", ids.get(l.from()), "toId", ids.get(l.to())));
                if (r.status() == 409 && l.type().equals("ERD_REL")) refused.incrementAndGet();
                else r.ok();
                int n = done.incrementAndGet();
                if (n % 20_000 == 0) log("setup: %,d / %,d links", n, links.size());
                return null;
            });
            log("setup: %,d links in %,d ms (%d reversed ERD duplicates refused)", links.size() - refused.get(), ms(t0), refused.get());
        }

        /** The FLOW lane moves the submitted 현업 요구사항 with a BA 요구사항 to 분석중 after their links. */
        private void waitForAnalysis() {
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(300);
            int analyzing = 0;
            while (System.nanoTime() < until) {
                analyzing = 0;
                for (JsonNode it : admin.get("/api/projects/" + project + "/items?type=BIZ_REQ").ok().get("items")) {
                    if (it.path("status").asString().equals("분석중")) analyzing++;
                }
                if (analyzing >= 900) break;
                sleep(2_000);
            }
            log("setup: %d 현업 요구사항 in 분석중", analyzing);
        }

        private void rounds() {
            List<Integer> idx = new ArrayList<>();
            for (int i = 0; i < 1_000; i++) if (openRound(i)) idx.add(i);
            parallel(idx, 16, i -> {
                SeedPlan.Ref ref = new SeedPlan.Ref("BA_REQ", i);
                as(creator(ref)).post("/api/items/" + ids.get(ref) + "/flow", Map.of("action", "REQUEST_CONFIRM")).ok();
                return null;
            });
            log("setup: %d confirmation rounds open", idx.size());
        }

        /**
         * The 기준선 taken before opening, so the run's is a second one: a second 기준선 once autovacuum had analyzed the
         * first was where the copy's plan went wrong.
         */
        private void firstBaseline() {
            long t0 = System.nanoTime();
            admin.post("/api/projects/" + project + "/baselines", Map.of("name", "착수 기준선")).ok();
            log("setup: 착수 기준선 in %,d ms", ms(t0));
        }
    }

    // ---- what the run knows of the project

    /** A list row the run needs: the seed's index from its code, its 업무's index, and who owns and made it. */
    record Row(long id, int index, String status, boolean isNew, int biz, long owner, long createdBy) {}

    /** What the run needs of the project, read from its lists by the admin before anyone signs in. */
    record World(long project, Map<String, Row[]> rows) {

        /** The rehearsal project's id, -1 when there is none yet. */
        static long projectId(Client.Session admin) {
            for (JsonNode p : admin.get("/api/projects").ok()) if (p.path("code").asString().equals(PROJECT)) return p.get("id").asLong();
            return -1;
        }

        static World load(Client.Session admin, Client client) {
            long project = projectId(admin);
            if (project < 0) throw new IllegalStateException("no project " + PROJECT + ": run --setup first");
            Map<Long, Integer> bizIndex = new HashMap<>();
            for (JsonNode b : admin.get("/api/projects/" + project + "/biz").ok()) {
                bizIndex.put(b.get("id").asLong(), Integer.parseInt(b.get("code").asString().substring(1)));
            }
            Map<String, Row[]> rows = new HashMap<>();
            for (SeedPlan.Top t : SeedPlan.TOP) {
                if (!List.of("BIZ_REQ", "BA_REQ", "PROGRAM", "TABLE").contains(t.type())) continue;
                Map<Integer, Row> byIndex = new java.util.TreeMap<>();
                for (JsonNode it : admin.get("/api/projects/" + project + "/items?type=" + t.type()).ok().get("items")) {
                    String code = it.get("code").asString();
                    if (!code.startsWith(t.prefix()) || code.length() != t.prefix().length() + 5) continue; // the composer's new 현업 요구사항
                    int i = Integer.parseInt(code.substring(code.length() - 5));
                    byIndex.put(i, new Row(it.get("id").asLong(), i, it.path("status").asString(), "NEW".equals(it.path("origin").asString()),
                            bizIndex.get(it.get("bizId").asLong()), it.path("ownerId").isNumber() ? it.get("ownerId").asLong() : -1,
                            it.get("createdBy").asLong()));
                }
                Row[] r = new Row[byIndex.isEmpty() ? 0 : ((java.util.TreeMap<Integer, Row>) byIndex).lastKey() + 1];
                byIndex.forEach((i, row) -> r[i] = row);
                rows.put(t.type(), r);
            }
            log("world: project %d; %d rounds open", project, java.util.Arrays.stream(rows.get("BA_REQ")).filter(r -> r.status().equals("확인요청")).count());
            return new World(project, rows);
        }

        /** Each editor's rows: the BA 요구사항 (editors 0 to 24) or 신규 테이블 (25 to 49) of its 업무, dealt in turn. */
        Map<Integer, List<Row>> shares() {
            Map<Integer, List<Row>> out = new HashMap<>();
            for (int b = 0; b < 10; b++) {
                deal(out, b, 0, java.util.Arrays.stream(rows.get("BA_REQ")).filter(r -> !openRound(r.index()) && r.status().equals("작성중")).toList());
                deal(out, b, 25, java.util.Arrays.stream(rows.get("TABLE")).filter(Row::isNew).toList());
            }
            return out;
        }

        private static void deal(Map<Integer, List<Row>> out, int biz, int first, List<Row> candidates) {
            List<Integer> editors = new ArrayList<>();
            for (int e = first; e < first + 25; e++) if (e % 10 == biz) editors.add(e);
            int k = 0;
            for (Row r : candidates) if (r.biz() == biz) out.computeIfAbsent(editors.get(k++ % editors.size()), x -> new ArrayList<>()).add(r);
        }

        Row bizReq(int index) {
            return rows.get("BIZ_REQ")[index];
        }

        List<Row> ownedBy(String type, long user) {
            return java.util.Arrays.stream(rows.get(type)).filter(r -> r.owner() == user).toList();
        }
    }

    // ---- the run

    /** A 확인 of a round opened at setup: its 현업 요구사항 should reach 반영완료 on the list of the BA who asked. */
    record Expect(long sentNanos, long requester) {}

    final class Run {
        private final World world;
        private final Map<Integer, List<Row>> shares;
        private final List<User> users = new ArrayList<>();
        /** By item: when the newest edit of it was sent; the 영향확인 and change notes it causes are timed from there. */
        private final Map<Long, Long> editSent = new ConcurrentHashMap<>();
        /** By BA 요구사항: when a 확인요청 of it was sent during the run, and when its 현업 answered. */
        private final Map<Long, Long> requestSent = new ConcurrentHashMap<>();
        private final Map<Long, Long> answerSent = new ConcurrentHashMap<>();
        /** By 현업 요구사항 id. */
        private final Map<Long, Expect> reflect = new ConcurrentHashMap<>();
        /** BA 요구사항 id to its 현업 요구사항 id, for the rounds opened at setup. */
        private final Map<Long, Long> setupRounds = new HashMap<>();
        private final AtomicInteger signedIn = new AtomicInteger();
        private long start;
        private long end;
        private final Map<String, User> byLogin = new ConcurrentHashMap<>();
        /** R1's documents and other people; null without --plan, Phase 2's day alone. */
        final DayDocs docs;
        final DayMorning morning;
        private final Client.Session admin;
        DayDocs.Check docCheck;
        int bellWrong = -1;
        int probeExit = Integer.MIN_VALUE;
        long restartDownMs = -1;
        long restartBackMs = -1;
        boolean restartAllBack;

        Run(World world, DayPlan plan, Client.Session admin) {
            this.world = world;
            this.admin = admin;
            this.shares = world.shares();
            for (Row r : world.rows().get("BA_REQ")) if (r.status().equals("확인요청")) setupRounds.put(r.id(), world.bizReq(r.index()).id());
            if (plan == null) {
                docs = null;
                morning = null;
                return;
            }
            Function<String, Client.Session> sessionOf = login -> {
                User u = byLogin.get(login);
                return u == null ? null : u.signedInAs;
            };
            docs = new DayDocs(client, plan, sessionOf);
            Map<Long, String> names = new HashMap<>();
            for (JsonNode u : admin.get("/api/admin/users").ok()) names.put(u.get("id").asLong(), u.path("displayName").asString());
            docs.names(names);
            morning = new DayMorning(client, world.project(), additions(admin).biz(), plan, docs, world, sessionOf);
            morning.load(admin);
        }

        String path(String rest) {
            return "/api/projects/" + world.project() + rest;
        }

        boolean run() {
            List<Person> order = new ArrayList<>(Person.cast());
            Collections.shuffle(order, new Random(7));
            for (Person p : order) users.add(new User(p));
            for (User u : users) byLogin.put(u.person.login(), u);
            Probes probes = new Probes(client, o.db(), () -> (int) users.stream().filter(User::connected).count(), signedIn::get);
            start = System.nanoTime();
            end = start + o.duration().toNanos();
            probes.start();
            log("run: %d users signing in over %ds; %d s in all", users.size(), o.signIn().toSeconds(), o.duration().toSeconds());
            if (morning != null) morning.startAll(start, end, o.signIn().toMillis());
            CompletableFuture<Void> probe = o.probe() == null ? null : CompletableFuture.runAsync(this::probe, client.threads);
            if (o.restartAt() != null) client.threads.execute(this::restartDrill);
            List<CompletableFuture<Void>> lives = new ArrayList<>();
            for (int k = 0; k < users.size(); k++) {
                User u = users.get(k);
                long at = start + o.signIn().toNanos() * k / users.size();
                lives.add(CompletableFuture.runAsync(() -> u.live(at), client.threads));
            }
            for (CompletableFuture<Void> f : lives) {
                try {
                    f.join();
                } catch (RuntimeException e) {
                    rec.error("a user stopped: " + e);
                }
            }
            log("run: time is up; waiting for edits still out");
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(60);
            while (System.nanoTime() < until && users.stream().anyMatch(u -> u.editor != null && !u.editor.pending.isEmpty())) sleep(100);
            sleep(2_000);
            probes.stop();
            if (docs != null) {
                Client.Session fresh = client.session(o.adminLogin());
                fresh.post("/api/auth/login", Map.of("login", o.adminLogin(), "password", o.adminPassword())).ok();
                docCheck = docs.verify(fresh);
                log("run: documents checked: %s", docCheck);
                bellWrong = bellCheck();
            }
            if (probe != null) {
                log("run: waiting for the browser probes");
                probe.join();
            }
            int lost = lostEdits();
            boolean pass = new Report(this, probes, lost).print();
            if (o.out() != null) {
                rec.writeCsv(o.out().resolve("samples"));
                probes.writeCsv(o.out());
                log("run: samples written to %s", o.out());
            }
            parallel(users, 50, u -> {
                u.close();
                return null;
            });
            return pass;
        }

        /** Acknowledged names that the lists do not hold at the end. */
        private int lostEdits() {
            Client.Session admin = client.session(o.adminLogin());
            admin.post("/api/auth/login", Map.of("login", o.adminLogin(), "password", o.adminPassword())).ok();
            Map<Long, String> now = new HashMap<>();
            for (String type : List.of("BA_REQ", "TABLE")) {
                for (JsonNode it : admin.get(path("/items?type=" + type)).ok().get("items")) now.put(it.get("id").asLong(), it.path("name").asString());
            }
            int lost = 0;
            for (User u : users) {
                if (u.editor == null) continue;
                for (var want : u.editor.acked.entrySet()) {
                    if (want.getValue().value().equals(now.get(want.getKey()))) continue;
                    lost++;
                    rec.error("lost edit: row " + want.getKey() + " holds " + now.get(want.getKey()) + ", acked " + want.getValue().value());
                }
            }
            return lost;
        }

        /** Each signed-in person's bell as their client last heard it (a push or the count asked on open) against the server's. */
        private int bellCheck() {
            sleep(3_000);
            List<Integer> wrong = parallel(users, 50, u -> {
                if (u.signedInAs == null || u.unread < 0) return 0;
                Client.Res r = u.signedInAs.get(path("/notifications/unread"));
                if (r.status() != 200) {
                    rec.error(u.person.login() + ": the bell's count answered " + r.status()); // 401: the session did not survive a restart
                    return 1;
                }
                int server = r.json().path("unread").asInt();
                if (server == u.unread) return 0;
                rec.error(u.person.login() + ": the bell shows " + u.unread + ", the server counts " + server);
                return 1;
            });
            int n = wrong.stream().mapToInt(Integer::intValue).sum();
            log("run: bells checked, %d wrong", n);
            return n;
        }

        /** The browser probes, once everyone has signed in: R1_PROBE names what they need. */
        private void probe() {
            sleep(Math.max(0, (start + o.signIn().toNanos() + TimeUnit.SECONDS.toNanos(30) - System.nanoTime()) / 1_000_000));
            Path dir = o.out() == null ? Path.of(".") : o.out();
            try {
                java.nio.file.Files.createDirectories(dir);
                Path ids = dir.resolve("probe.json");
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("project", world.project());
                m.put("biz", additions(admin).biz());
                m.put("viewer", Person.cast().stream().filter(p -> p.role() == Role.VIEWER).reduce((a, b) -> b).orElseThrow().login());
                m.put("password", PASSWORD);
                m.put("admin", new Person(Role.ADMIN, 9).login());
                List<Long> hot = new ArrayList<>(), drawings = new ArrayList<>();
                for (DayPlan.Timeline t : docs.lives.stream().map(l -> l.tl).toList()) (t.drawing() ? drawings : hot).add(t.doc().id());
                m.put("hot", hot);
                m.put("drawings", drawings);
                // unscripted documents with content for the probe's own writing: 화면 index 40 and 41
                List<Long> screens = new ArrayList<>(docs.planDocs().keySet()).subList(40, 42);
                m.put("free", screens);
                java.nio.file.Files.writeString(ids, client.json.writeValueAsString(m));
                log("run: browser probes start: %s", o.probe());
                ProcessBuilder pb = new ProcessBuilder("sh", "-c", o.probe()).redirectErrorStream(true).redirectOutput(dir.resolve("probe.log").toFile());
                pb.environment().put("R1_PROBE", ids.toAbsolutePath().toString());
                Process p = pb.start();
                probeExit = p.waitFor();
                log("run: browser probes exited %d (%s)", probeExit, dir.resolve("probe.log"));
            } catch (java.io.IOException e) {
                rec.error("the browser probes did not start: " + e);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }

        /**
         * The restart drill: the server stopped and started at --restart-at as an operator would, then every socket must come
         * back by itself. Failures while it is down are what every user would see then, counted apart.
         */
        private void restartDrill() {
            sleep(Math.max(0, (start + o.restartAt().toNanos() - System.nanoTime()) / 1_000_000));
            log("run: restart drill: %s", o.restart());
            rec.restarting = true;
            long t0 = System.nanoTime();
            try {
                int code = new ProcessBuilder("sh", "-c", o.restart()).inheritIO().start().waitFor();
                if (code != 0) rec.error("the restart command exited " + code);
            } catch (java.io.IOException e) {
                rec.error("the restart command did not run: " + e);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
            long up = System.nanoTime();
            restartDownMs = (up - t0) / 1_000_000;
            long until = up + TimeUnit.SECONDS.toNanos(120);
            while (System.nanoTime() < until) {
                boolean lists = users.stream().allMatch(u -> u.signedInAs == null || u.connected());
                boolean tabs = morning == null || morning.connected() == morning.socks.size();
                boolean documents = docs == null || docs.allSynced();
                if (lists && tabs && documents) {
                    restartAllBack = true;
                    break;
                }
                sleep(100);
            }
            restartBackMs = (System.nanoTime() - up) / 1_000_000;
            log("run: restart drill: down %,d ms; %s back %,d ms after it was up (lists %d of %d, second tabs %d of %d, documents %d of %d)",
                    restartDownMs, restartAllBack ? "every socket" : "NOT every socket", restartBackMs,
                    users.stream().filter(u -> u.signedInAs != null && u.connected()).count(), users.stream().filter(u -> u.signedInAs != null).count(),
                    morning == null ? 0 : morning.connected(), morning == null ? 0 : morning.socks.size(),
                    docs == null ? 0 : docs.openSockets(), docs == null ? 0 : docs.wantedSockets());
            sleep(5_000);
            rec.restarting = false;
        }

        boolean running() {
            return System.nanoTime() < end;
        }

        /**
         * Sleeps {@code ms}, or until the end and answers false. A pause cut short by the end must not answer true: every
         * user asleep across the end would wake a moment before it and act at once, a burst no real morning has.
         */
        boolean pause(long ms) {
            long left = (end - System.nanoTime()) / 1_000_000;
            if (ms >= left) {
                sleep(left);
                return false;
            }
            sleep(ms);
            return running();
        }

        long between(Random rnd, long fromMs, long toMs) {
            return fromMs + (long) (rnd.nextDouble() * (toMs - fromMs));
        }

        List<User> users() {
            return users;
        }

        /** One person through the morning: sign in, land on the home, then what their role does. */
        final class User implements Client.Handler {
            final Person person;
            final Random rnd;
            private Client.Session s;
            private volatile Client.Sock sock;
            private volatile boolean onHome;
            /** A home reload is waiting out the web app's gap (web/src/home/reloadGate.ts). */
            private final AtomicBoolean homeDue = new AtomicBoolean();
            private volatile boolean watchesReflected;
            private volatile String list;
            /** By row: the newest edit this socket has timed. A later message about the row (its status, say) repeats the name. */
            private final Map<Long, Long> timed = new ConcurrentHashMap<>();
            Editor editor;
            private final Semaphore asked = new Semaphore(0);
            /** Set once signed in: R1's other tabs of this person use the same session. */
            volatile Client.Session signedInAs;
            /** The bell's count as this client last heard it, -1 before it asked. */
            volatile int unread = -1;
            private int opens;

            User(Person person) {
                this.person = person;
                this.rnd = new Random(person.role().ordinal() * 1_000L + person.n());
            }

            boolean connected() {
                Client.Sock k = sock;
                return k != null && k.connected();
            }

            void close() {
                Client.Sock k = sock;
                if (k != null) k.close();
            }

            void live(long signInAt) {
                sleep((signInAt - System.nanoTime()) / 1_000_000);
                s = client.session(person.login());
                Client.Res r = s.call("signin", "POST", "/api/auth/login", Map.of("login", person.login(), "password", PASSWORD));
                if (r.status() != 200) {
                    rec.error(person.login() + " could not sign in: " + r.status());
                    return;
                }
                signedIn.incrementAndGet();
                signedInAs = s;
                s.fetch("home", path("/home"));
                sock = client.new Sock(s, world.project(), this, this::opened);
                sock.connect();
                switch (person.role()) {
                    case BUSINESS -> {
                        onHome = true;
                        if (person.n() < 150) answer();
                        else idle();
                    }
                    case BA -> {
                        if (person.n() < 50) edit();
                        else {
                            watchesReflected = true;
                            open("BIZ_REQ");
                            idle();
                        }
                    }
                    case DEV -> {
                        if (person.n() < 100) work();
                        else {
                            onHome = true;
                            idle();
                        }
                    }
                    case VIEWER -> {
                        onHome = true;
                        idle();
                    }
                    case ADMIN -> {
                        onHome = true;
                        if (person.n() == 0) baseline();
                        idle();
                    }
                }
            }

            /** After every hello: the bell asks for its count; after a reconnect, the batches not yet answered go again, as SyncSocket sends them. */
            private void opened() {
                unread = s.call("unread", "GET", path("/notifications/unread"), null).json().path("unread").asInt(unread);
                if (opens++ > 0 && editor != null) editor.resendPending();
            }

            private void idle() {
                while (pause(1_000)) {
                    // on the home, reading it again on each push
                }
            }

            /** The list page: subscribe, then load it, as the web app does. */
            private void open(String type) {
                if (list != null) sock.unsub(list);
                list = type;
                sock.sub(type);
                s.fetch("list." + type, path("/items?type=" + type));
            }

            /** A 현업: what waits in 확인 대기, each opened, read a while, then 확인 or 보완요청. */
            private void answer() {
                if (!pause(between(rnd, 10_000, 60_000))) return;
                Set<Long> answered = new java.util.HashSet<>();
                while (running()) {
                    List<Long> waiting = new ArrayList<>();
                    for (JsonNode c : s.call("todo", "GET", path("/todo"), null).ok().path("confirm")) {
                        long id = c.path("item").path("id").asLong();
                        if (!answered.contains(id)) waiting.add(id);
                    }
                    if (waiting.isEmpty()) {
                        try {
                            asked.tryAcquire(Math.min(between(rnd, 60_000, 120_000), Math.max(0, (end - System.nanoTime()) / 1_000_000)), TimeUnit.MILLISECONDS);
                        } catch (InterruptedException e) {
                            return;
                        }
                        continue;
                    }
                    for (long id : waiting) {
                        JsonNode item = s.call("item", "GET", "/api/items/" + id, null).ok();
                        s.call("seen", "POST", "/api/items/" + id + "/seen", null);
                        JsonNode flow = s.call("flow.view", "GET", "/api/items/" + id + "/flow", null).ok();
                        if (!pause(between(rnd, 20_000, 180_000))) return;
                        boolean yes = rnd.nextDouble() < 0.8;
                        Map<String, Object> body = new LinkedHashMap<>();
                        body.put("action", yes ? "CONFIRM" : "ASK_REVISION");
                        if (!yes) body.put("text", "조회 조건에 기간 구분을 추가해 주세요.");
                        body.put("seenStatus", flow.path("status").asString());
                        body.put("seenVersion", item.path("version").asLong());
                        long sent = System.nanoTime();
                        Long biz = setupRounds.get(id);
                        JsonNode ba = flow.path("round").path("requestedBy");
                        if (yes && biz != null) reflect.put(biz, new Expect(sent, ba.path("id").asLong()));
                        answerSent.put(id, sent);
                        Client.Res r = s.call("flow", "POST", "/api/items/" + id + "/flow", body);
                        rec.since("flow." + body.get("action"), sent);
                        answered.add(id);
                        if (r.status() == 409) {
                            rec.count("flow.stale");
                            if (biz != null) reflect.remove(biz);
                        } else if (r.status() != 200) {
                            rec.error(person.login() + ": " + body.get("action") + " answered " + r.status() + " " + r.json());
                        } else {
                            rec.count("flow." + body.get("action"));
                        }
                    }
                }
            }

            /** A BA: its share of rows in turn, one edit every few seconds; a BA 요구사항 editor asks for one confirmation. */
            private void edit() {
                String type = person.n() < 25 ? "BA_REQ" : "TABLE";
                List<Row> share = new ArrayList<>(shares.getOrDefault(person.n(), List.of()));
                if (share.isEmpty()) {
                    rec.error(person.login() + " has no rows to edit");
                    idle();
                    return;
                }
                editor = new Editor(this, type);
                open(type);
                long askAt = type.equals("BA_REQ") ? start + TimeUnit.MILLISECONDS.toNanos(between(rnd, 180_000, 480_000)) : Long.MAX_VALUE;
                long next = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(EDIT_EVERY_MS * person.n() / 50);
                int k = 0;
                while (true) {
                    if (!pause((next - System.nanoTime()) / 1_000_000)) return;
                    if (System.nanoTime() >= askAt) {
                        askAt = Long.MAX_VALUE;
                        Row ask = share.stream().filter(r -> r.index() < 900).findFirst().orElse(null);
                        if (ask != null) {
                            share.remove(ask);
                            requestConfirm(ask);
                        }
                    }
                    editor.edit(share.get(k++ % share.size()).id());
                    next += TimeUnit.MILLISECONDS.toNanos(EDIT_EVERY_MS);
                }
            }

            private void requestConfirm(Row r) {
                long sent = System.nanoTime();
                requestSent.put(r.id(), sent);
                Client.Res res = s.call("flow", "POST", "/api/items/" + r.id() + "/flow", Map.of("action", "REQUEST_CONFIRM", "seenStatus", "작성중"));
                rec.since("flow.REQUEST_CONFIRM", sent);
                if (res.status() == 200) rec.count("flow.REQUEST_CONFIRM");
                else rec.error(person.login() + ": REQUEST_CONFIRM answered " + res.status() + " " + res.json());
            }

            /** A developer: the 프로그램 or 테이블 list, the 명세 of their items, 영향확인 대기 cleared from the bell. */
            private void work() {
                String type = person.n() % 2 == 0 ? "PROGRAM" : "TABLE";
                open(type);
                int cycle = 0, moveAt = 4 + rnd.nextInt(4);
                while (pause(between(rnd, 15_000, 30_000))) {
                    if (++cycle == moveAt) {
                        cycle = 0;
                        moveAt = 4 + rnd.nextInt(4);
                        type = type.equals("PROGRAM") ? "TABLE" : "PROGRAM";
                        open(type);
                    } else if (rnd.nextBoolean()) {
                        List<Row> mine = world.ownedBy(type, s.userId);
                        Row[] all = world.rows().get(type);
                        long id = mine.isEmpty() ? all[rnd.nextInt(all.length)].id() : mine.get(rnd.nextInt(mine.size())).id();
                        s.call("seen", "POST", "/api/items/" + id + "/seen", null);
                        s.fetch("spec", "/api/items/" + id + "/spec");
                    } else {
                        JsonNode recheck = s.call("todo", "GET", path("/todo"), null).ok().path("recheck");
                        if (!recheck.isEmpty()) {
                            long source = recheck.get(0).path("source").path("id").asLong();
                            Client.Res r = s.call("impact.ack", "POST", "/api/impact/sources/" + source + "/ack", null);
                            if (r.status() == 200) rec.count("impact.ack");
                            else rec.error(person.login() + ": 영향확인 확인 answered " + r.status() + " " + r.json());
                        }
                    }
                }
            }

            private void baseline() {
                if (!pause(o.duration().toMillis() / 2)) return;
                log("run: %s takes a 기준선", person.login());
                Client.Res r = s.call("baseline", "POST", path("/baselines"), Map.of("name", "부하 시험 " + LocalTime.now().withNano(0)));
                if (r.status() != 200) rec.error("기준선 answered " + r.status() + " " + r.json());
                else log("run: 기준선 %d taken", r.json().path("id").asLong());
            }

            @Override
            public void on(String type, String text, long at) {
                switch (type) {
                    case "items" -> items(client.json.readTree(text), at);
                    case "inbox" -> inbox(client.json.readTree(text), at);
                    case "ack" -> {
                        JsonNode m = client.json.readTree(text);
                        if (editor != null) editor.acked(m.get("op").asString(), m.path("rejected"));
                    }
                    case "error" -> {
                        JsonNode m = client.json.readTree(text);
                        JsonNode op = m.get("op");
                        if (op != null && !op.isNull() && editor != null) editor.failed(op.asString(), m.path("code").asString(), m.path("message").asString());
                        else rec.error(person.login() + ": " + text);
                    }
                    case "reload" -> {
                        String l = list;
                        if (l != null) client.threads.execute(() -> s.fetch("list.reload", path("/items?type=" + l)));
                    }
                    default -> {}
                }
            }

            private void items(JsonNode m, long at) {
                for (JsonNode it : m.path("items")) {
                    String name = it.path("name").asString();
                    if (name.startsWith("lt:")) {
                        long sent = Long.parseLong(name.split(":")[1]);
                        Long had = timed.put(it.get("id").asLong(), sent);
                        if (sent >= start && (had == null || sent > had)) rec.add("propagation", (at - sent) / 1_000);
                    }
                    if (watchesReflected && REFLECTED.equals(it.path("status").asString())) {
                        long id = it.get("id").asLong();
                        Expect e = reflect.get(id);
                        if (e != null && e.requester() == s.userId && reflect.remove(id, e)) rec.add("reflected", (at - e.sentNanos()) / 1_000);
                    }
                }
            }

            private void inbox(JsonNode m, long at) {
                JsonNode count = m.get("unread");
                if (count != null && count.isNumber()) unread = count.asInt();
                JsonNode note = m.get("note");
                if (note != null && !note.isNull()) {
                    String kind = note.path("kind").asString();
                    long item = note.path("item").path("id").asLong();
                    rec.count("note." + kind);
                    Long sent = switch (kind) {
                        case "IMPACT", "CHANGE" -> editSent.get(item);
                        case "CONFIRM_REQUEST" -> requestSent.get(item);
                        case "CONFIRM_RESULT" -> answerSent.get(item);
                        case "MENTION", "REPLY", "TEXT_MENTION" -> docs == null ? null : docs.causes.get(kind + ":" + item);
                        default -> null;
                    };
                    if (sent != null) rec.add(kind.equals("IMPACT") ? "impact.note" : "inbox." + kind, (at - sent) / 1_000);
                    if (kind.equals("CONFIRM_REQUEST")) asked.release();
                }
                // as reloadGate does: the first push of a burst reloads RELOAD_GAP_MS later, and the rest of it rides along
                if (onHome) {
                    rec.count("home.on-push");
                    if (homeDue.compareAndSet(false, true)) {
                        client.threads.execute(() -> {
                            sleep(RELOAD_GAP_MS);
                            homeDue.set(false);
                            rec.count("home.reload");
                            s.fetch("home", path("/home"));
                        });
                    }
                }
            }
        }

        /** A BA's edits: each answered by an ack, or BUSY and sent again, as the web client does. */
        final class Editor {
            record Edit(long seq, long row, String value, long sentNanos) {}

            private final User user;
            private final String type;
            final Map<String, Edit> pending = new ConcurrentHashMap<>();
            /** Per row: the op last sent, and the latest-sent edit the server acknowledged. */
            private final Map<Long, String> lastOp = new ConcurrentHashMap<>();
            final Map<Long, Edit> acked = new ConcurrentHashMap<>();
            private long seq;

            Editor(User user, String type) {
                this.user = user;
                this.type = type;
            }

            void edit(long row) {
                user.sock.focus(type, row, "name");
                String op = UUID.randomUUID().toString();
                long sent = System.nanoTime();
                String value = "lt:" + sent + ":" + user.s.userId;
                pending.put(op, new Edit(++seq, row, value, sent));
                lastOp.put(row, op);
                editSent.put(row, sent);
                send(op, row, value);
                rec.count("edits.sent");
            }

            private void send(String op, long row, String value) {
                Map<String, Object> batch = Map.of("edits", List.of(Map.of("itemId", row, "field", "name", "value", value)));
                user.sock.send(Map.of("t", "batch", "op", op, "project", world.project(), "batch", batch));
            }

            void resendPending() {
                pending.forEach((op, e) -> {
                    rec.count("edits.resent-on-reconnect");
                    send(op, e.row(), e.value());
                });
            }

            void acked(String op, JsonNode rejected) {
                Edit e = pending.remove(op);
                if (e == null) return;
                rec.since("edit.ack", e.sentNanos());
                if (!rejected.isEmpty()) {
                    rec.error(user.person.login() + ": refused " + rejected);
                    return;
                }
                rec.count("edits.acked");
                acked.merge(e.row(), e, (had, now) -> now.seq() > had.seq() ? now : had);
            }

            void failed(String op, String code, String message) {
                Edit e = pending.get(op);
                if (e == null) return;
                if (!"BUSY".equals(code)) {
                    pending.remove(op);
                    rec.error(user.person.login() + ": " + code + " " + message);
                    return;
                }
                rec.count("edits.busy");
                if (!op.equals(lastOp.get(e.row()))) {
                    pending.remove(op);
                    return;
                }
                client.threads.execute(() -> {
                    sleep(BUSY_RETRY_MS);
                    rec.count("edits.resent");
                    send(op, e.row(), e.value());
                });
            }
        }
    }

    // ---- the report

    /** A bound of the brief and whether the run kept it. */
    record Bound(String name, boolean pass, String measured) {}

    /** R1's timings by label, each a series of DayDocs or DayMorning. */
    static final Map<String, String> R1_TIMINGS = new LinkedHashMap<>();

    static {
        String[][] t = {
            {"document open, writer", "doc.open"}, {"document open, reader", "doc.open.reader"}, {"그림 document open", "drawing.open"},
            {"co-typing relay", "doc.relay"}, {"relay to a reader", "doc.relay.reader"}, {"update ack", "doc.ack"},
            {"그림 move to the other", "drawing.relay"}, {"그림 drag to the other", "drawing.drag"},
            {"range comment", "comment.create"}, {"reply", "comment.reply"}, {"resolve", "comment.resolve"}, {"anchor moved", "comment.anchor"},
            {"mention picker", "mention.picker"}, {"버전 기록", "doc.versions"}, {"a version read", "doc.version"}, {"restored", "doc.restored"},
            {"markdown export, 30 documents", "doc.export"}, {"search", "search"}, {"document search", "doc.search"},
            {"similar items", "similar"}, {"composer first save", "compose.create"}, {"composer save", "compose.save"},
            {"제출", "compose.submit"}, {"연결 추천", "link.suggest"}, {"현황", "status"}, {"주간 보고", "weekly"},
            {"주간 보고 workbook", "weekly.export"}, {"추적표", "trace"}, {"ERD open (lists, dsub, GET)", "erd.open"},
            {"ERD view GET", "erd.open.get"}, {"물리 ERD open", "erd.open.physical"}, {"ERD drag to others", "erd.drag"},
            {"ERD PUT nodes", "erd.put"}, {"ERD move to others", "erd.moved"}, {"관계 added", "erd.rel.add"},
            {"관계 changed", "erd.rel.change"}, {"관계 deleted", "erd.rel.delete"}, {"IO list GET", "io.list"},
            {"IO 항목 edit ack", "io.ack"}, {"IO 항목 edit to others", "io.propagation"}, {"document reopen after the restart", "restart.doc.reopen"},
        };
        for (String[] r : t) R1_TIMINGS.put(r[0], r[1]);
    }

    final class Report {
        private final Run run;
        private final Probes probes;
        private final int lost;

        Report(Run run, Probes probes, int lost) {
            this.run = run;
            this.probes = probes;
            this.lost = lost;
        }

        boolean print() {
            int connected = (int) run.users().stream().filter(Run.User::connected).count();
            System.out.println();
            System.out.printf("users            %d signed in, %d of %d sockets connected at the end%n", run.signedIn.get(), connected, run.users().size());
            System.out.printf("disconnects      %d; socket opens that failed and were tried again %d%n", rec.disconnects.get(), rec.failedOpens.get());
            System.out.printf("server errors    %d (5xx)%n", rec.serverErrors.get());
            System.out.printf("errors           %d in all%n", rec.errors.get());
            System.out.printf("edits            sent %d, acked %d, busy %d, resent %d, lost %d%n", rec.counted("edits.sent"), rec.counted("edits.acked"),
                    rec.counted("edits.busy"), rec.counted("edits.resent"), lost);
            System.out.printf("counts           %s%n", rec.counts());
            System.out.println();
            System.out.println("timing                          p50 / p95 / p99 / max (n)");
            Map<String, String> timings = new LinkedHashMap<>();
            timings.put("sign-in", "signin");
            timings.put("/home", "home");
            for (String l : rec.names("list.")) timings.put("list GET " + l.substring(5), l);
            timings.put("/spec", "spec");
            timings.put("/todo", "todo");
            timings.put("bell count", "unread");
            timings.put("item open", "item");
            timings.put("seen", "seen");
            timings.put("flow view", "flow.view");
            timings.put("flow action", "flow");
            for (String l : rec.names("flow.")) if (!l.equals("flow.view")) timings.put("  " + l.substring(5), l);
            timings.put("영향확인 확인 (bell)", "impact.ack");
            timings.put("edit ack", "edit.ack");
            timings.put("propagation", "propagation");
            timings.put("확인 to 반영완료 on the BA's list", "reflected");
            timings.put("edit to IMPACT note", "impact.note");
            for (String l : rec.names("inbox.")) timings.put("inbox push " + l.substring(6), l);
            timings.put("기준선", "baseline");
            timings.forEach((label, name) -> System.out.printf("  %-30s %s%n", label, Recorder.row(rec.sorted(name))));
            long[] inbox = rec.names("inbox.").stream().flatMapToLong(n -> java.util.Arrays.stream(rec.sorted(n))).sorted().toArray();
            System.out.printf("  %-30s %s%n", "inbox push (all kinds above)", Recorder.row(inbox));
            if (run.morning != null) {
                System.out.println();
                System.out.println("R1 timing                       p50 / p95 / p99 / max (n)");
                R1_TIMINGS.forEach((label, name) -> System.out.printf("  %-30s %s%n", label, Recorder.row(rec.sorted(name))));
                double seconds = o.duration().toSeconds();
                int in = rec.counts().entrySet().stream().filter(e -> e.getKey().startsWith("ws.in.")).mapToInt(Map.Entry::getValue).sum();
                System.out.printf("messages         /ws in %,.0f a second, out %,.0f; /ws/doc in %,.0f a second, out %,.0f%n", in / seconds,
                        rec.counted("ws.out") / seconds, rec.counted("doc.in") / seconds, rec.counted("doc.out") / seconds);
                System.out.printf("R1 sockets       %d document sockets open at the end; %d of %d second tabs connected; document reconnects %d of %d drops%n",
                        run.docs.openSockets(), run.morning.connected(), run.morning.socks.size(), run.docs.reopened.get(), run.docs.disconnects.get());
                System.out.printf("documents        %s%n", run.docCheck);
                System.out.printf("bells            %d wrong at the end%n", run.bellWrong);
                if (o.probe() != null) System.out.printf("browser probes   exit %d%n", run.probeExit);
                if (o.restartAt() != null) {
                    System.out.printf("restart drill    down %,d ms; %s back %,d ms later; %d failures while down: %s%n", run.restartDownMs,
                            run.restartAllBack ? "every socket" : "NOT every socket", run.restartBackMs, rec.restartFailures.get(), rec.restartSamples());
                }
            }

            System.out.println();
            if (probes.sampledServer()) {
                var c = Probes.serverColumns();
                double[] active = probes.serverColumn(c.get("pool_active")), pending = probes.serverColumn(c.get("pool_pending"));
                double[] heap = probes.serverColumn(c.get("heap_mb")), cpu = probes.serverColumn(c.get("server_cpu_pct"));
                double[] gcCount = probes.serverColumn(c.get("gc_count")), gcMs = probes.serverColumn(c.get("gc_ms")), gcMax = probes.serverColumn(c.get("gc_max_ms"));
                double[] gen = probes.serverColumn(c.get("loadgen_cpu_pct")), host = probes.serverColumn(c.get("host_cpu_pct")), load = probes.serverColumn(c.get("load1"));
                System.out.printf("pool             active p50 %.0f, p95 %.0f, max %.0f of 20; pending p95 %.0f, max %.0f (%d samples, 1 s apart)%n",
                        Probes.p(active, 50), Probes.p(active, 95), Probes.p(active, 100), Probes.p(pending, 95), Probes.p(pending, 100), active.length);
                System.out.printf("heap             used max %.0f MB; GC %.0f pauses, %.0f ms in all, longest %.1f ms%n", Probes.p(heap, 100),
                        Probes.p(gcCount, 100), Probes.p(gcMs, 100), Probes.p(gcMax, 100));
                System.out.printf("CPU              server p50 %.0f%%, p95 %.0f%%, max %.0f%% of 1,000%%; host p95 %.0f%%; load generator p95 %.0f%%; load average %.1f to %.1f%n",
                        Probes.p(cpu, 50) * 10, Probes.p(cpu, 95) * 10, Probes.p(cpu, 100) * 10, Probes.p(host, 95), Probes.p(gen, 95) * 10,
                        Probes.p(load, 0), Probes.p(load, 100));
            } else {
                System.out.println("server gauges    not sampled: start the server with --management.endpoints.web.exposure.include=health,metrics");
            }
            if (probes.sampledQueue()) {
                for (String lane : Probes.LANES) {
                    System.out.printf("queue %-10s lag %s; most rows waiting %d%n", lane, Recorder.row(probes.lag(lane)), probes.maxRows(lane));
                }
                System.out.printf("database         parked rows %d; active backends max %d; waiting on a lock max %d (%d samples, 250 ms apart)%n", probes.parked(),
                        probes.maxQueueColumn(1), probes.maxQueueColumn(2), probes.queueSamples());
            } else {
                System.out.println("queue            not sampled: give --db");
            }
            rec.errorSamples().forEach(e -> System.out.println("  error: " + e));

            List<Bound> bounds = new ArrayList<>();
            bounds.add(new Bound("every socket connected, no 5xx",
                    connected == run.users().size() && rec.disconnects.get() == 0 && rec.failedOpens.get() == 0 && rec.serverErrors.get() == 0,
                    connected + " connected, " + rec.disconnects.get() + " disconnects, " + rec.failedOpens.get() + " failed opens, " + rec.serverErrors.get() + " 5xx"));
            bounds.add(p95("propagation p95 < 300 ms", "propagation", 300));
            for (String l : rec.names("list.")) if (!l.equals("list.reload")) bounds.add(p95(l.substring(5) + " list GET p95 < 1 s", l, 1_000));
            bounds.add(p95("/home p95 < 500 ms", "home", 500));
            bounds.add(p95("flow action p95 < 500 ms", "flow", 500));
            bounds.add(p95("반영완료 visible p95 < 2 s", "reflected", 2_000));
            bounds.add(p95("IMPACT note p95 < 5 s", "impact.note", 5_000));
            if (probes.sampledQueue()) {
                bounds.add(new Bound("no parked queue rows", probes.parked() == 0, probes.parked() + " parked"));
                for (String lane : Probes.LANES) {
                    double p = Recorder.pct(probes.lag(lane), 95);
                    bounds.add(new Bound(lane + " queue lag p95 < 2 s", p < 2_000, String.format("%,.0f ms", p)));
                }
            } else {
                bounds.add(new Bound("queue: parked rows and lag", false, "not sampled (--db)"));
            }
            if (run.morning != null) {
                bounds.add(p95("document open p95 < 500 ms", "doc.open", 500));
                bounds.add(p95("document open, reader p95 < 500 ms", "doc.open.reader", 500));
                bounds.add(p95("그림 document open p95 < 500 ms", "drawing.open", 500));
                bounds.add(p95("co-typing relay p95 < 150 ms", "doc.relay", 150));
                bounds.add(p95("relay to a reader p95 < 150 ms", "doc.relay.reader", 150));
                bounds.add(p95("그림 move to the other p95 < 300 ms", "drawing.relay", 300));
                bounds.add(p95("그림 drag to the other p95 < 300 ms", "drawing.drag", 300));
                bounds.add(p95("추적표 GET p95 < 2 s", "trace", 2_000));
                bounds.add(p95("현황 p95 < 500 ms", "status", 500));
                bounds.add(p95("주간 보고 p95 < 1 s", "weekly", 1_000));
                bounds.add(p95("주간 보고 workbook p95 < 5 s", "weekly.export", 5_000));
                bounds.add(p95("similar items p95 < 150 ms", "similar", 150));
                bounds.add(p95("연결 추천 p95 < 150 ms", "link.suggest", 150));
                bounds.add(p95("mention picker p95 < 100 ms", "mention.picker", 100));
                bounds.add(p95("ERD view GET p95 < 2 s", "erd.open.get", 2_000));
                bounds.add(p95("ERD drag to others p95 < 300 ms", "erd.drag", 300));
                bounds.add(p95("ERD move to others p95 < 300 ms", "erd.moved", 300));
                bounds.add(p95("IO 항목 edit to others p95 < 300 ms", "io.propagation", 300));
                DayDocs.Check c = run.docCheck;
                bounds.add(new Bound("no lost keystroke, every copy alike", c != null && c.lost() == 0 && c.differ() == 0 && c.unknown() == 0, String.valueOf(c)));
                bounds.add(new Bound("every bell right at the end", run.bellWrong == 0, run.bellWrong + " wrong"));
                bounds.add(new Bound("every second tab connected", run.morning.connected() == run.morning.socks.size(),
                        run.morning.connected() + " of " + run.morning.socks.size()));
                if (o.probe() != null) bounds.add(new Bound("browser probes passed", run.probeExit == 0, "exit " + run.probeExit));
                if (o.restartAt() != null) {
                    bounds.add(new Bound("after the restart every socket back", run.restartAllBack, String.format("%,d ms after the server was up", run.restartBackMs)));
                }
            }
            bounds.add(new Bound("no lost edit, no other error", lost == 0 && rec.errors.get() == 0, lost + " lost, " + rec.errors.get() + " errors"));
            System.out.println();
            bounds.forEach(b -> System.out.printf("%s  %-36s %s%n", b.pass() ? "pass" : "FAIL", b.name(), b.measured()));
            boolean pass = bounds.stream().allMatch(Bound::pass);
            System.out.println(pass ? "PASS" : "FAIL");
            return pass;
        }

        private Bound p95(String name, String series, double limitMs) {
            long[] s = rec.sorted(series);
            double p = Recorder.pct(s, 95);
            return new Bound(name, s.length > 0 && p < limitMs, s.length == 0 ? "no samples" : String.format("%,.1f ms (%,d)", p, s.length));
        }
    }

    private static long ms(long sinceNanos) {
        return (System.nanoTime() - sinceNanos) / 1_000_000;
    }
}
