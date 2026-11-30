package req.loadtest;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import tools.jackson.databind.JsonNode;

/**
 * R1's people beside the documents' ({@link DayDocs}): the composer, the busy morning's reads, the two ERDs, the IO lists
 * of the drawing 화면 and the documents' export. docs/perf/phase4.md 출시 시험 (R1) names each, who does it and how often.
 */
final class DayMorning {

    static final int ERD_BIZ = DayAdditions.ERD_BIZ;
    static final int TABLE_BIZ = DayAdditions.TABLE_BIZ;
    static final String[] QUERIES = {"증거금", "한도", "정산", "계좌", "조회", "알림", "마감", "영업일", "잔고", "승인"};

    private final Client client;
    private final Recorder rec;
    private final long project;
    private final long[] biz;
    private final DayPlan plan;
    private final DayDocs docs;
    private final DayOne.World world;
    private final Function<String, Client.Session> sessionOf;
    private volatile long start;
    private volatile long end;
    final List<Client.Sock> socks = new CopyOnWriteArrayList<>();
    /** By mover: when the newest PUT of its places left; the diagram message it causes is timed from there. */
    private final Map<Long, Long> putSent = new ConcurrentHashMap<>();
    /** By item and x (in thousandths): when that drag message left. */
    private final Map<String, Long> dragSent = new ConcurrentHashMap<>();
    /** By IO 항목: the rename this run sent last, timed on every IO list that shows it. */
    private final Map<Long, Long> ioSent = new ConcurrentHashMap<>();
    private long logical = -1;
    private List<Long> entities = List.of();
    private final Map<Long, List<Long>> ioOf = new HashMap<>();

    DayMorning(Client client, long project, long[] biz, DayPlan plan, DayDocs docs, DayOne.World world, Function<String, Client.Session> sessionOf) {
        this.client = client;
        this.rec = client.rec;
        this.project = project;
        this.biz = biz;
        this.plan = plan;
        this.docs = docs;
        this.world = world;
        this.sessionOf = sessionOf;
    }

    /** What the actors need of the project, read by the admin before anyone signs in. */
    void load(Client.Session admin) {
        JsonNode view = admin.get("/api/projects/" + project + "/diagrams/biz/" + biz[ERD_BIZ] + "?type=ENTITY").ok();
        logical = view.get("id").asLong();
        List<Long> ids = new ArrayList<>();
        for (JsonNode n : admin.get("/api/diagrams/" + logical).ok().path("nodes")) ids.add(n.get("itemId").asLong());
        entities = ids;
        for (DayPlan.Timeline t : plan.drawings()) {
            List<Long> io = new ArrayList<>();
            for (JsonNode it : admin.get("/api/projects/" + project + "/items?type=SCREEN_IO&parent=" + t.doc().id()).ok().get("items")) io.add(it.get("id").asLong());
            ioOf.put(t.doc().id(), io);
        }
        DayOne.log("morning: 논리 ERD %d of %d 엔터티; %d drawing 화면 with %d IO 항목", logical, entities.size(), ioOf.size(),
                ioOf.values().stream().mapToInt(List::size).sum());
    }

    boolean running() {
        return System.nanoTime() < end;
    }

    /** Sleeps {@code ms}, or until the end and answers false. */
    boolean pause(long ms) {
        long left = (end - System.nanoTime()) / 1_000_000;
        if (ms >= left) {
            DayOne.sleep(left);
            return false;
        }
        DayOne.sleep(ms);
        return running();
    }

    private static long between(Random rnd, long fromMs, long toMs) {
        return fromMs + (long) (rnd.nextDouble() * (toMs - fromMs));
    }

    private void at(long offsetMs, Runnable r) {
        client.threads.execute(() -> {
            DayOne.sleep((start + TimeUnit.MILLISECONDS.toNanos(offsetMs) - System.nanoTime()) / 1_000_000);
            if (!running()) return;
            try {
                r.run();
            } catch (RuntimeException e) {
                rec.error("an R1 actor stopped: " + e);
            }
        });
    }

    private Client.Session waitFor(String login) {
        while (running()) {
            Client.Session s = sessionOf.apply(login);
            if (s != null) return s;
            DayOne.sleep(1_000);
        }
        return null;
    }

    private static String login(DayOne.Role role, int n) {
        return new DayOne.Person(role, n).login();
    }

    private String path(String rest) {
        return "/api/projects/" + project + rest;
    }

    /** Every actor of R1, each from its time; {@code signInMs}: when the last person has signed in. */
    void startAll(long start, long end, long signInMs) {
        this.start = start;
        this.end = end;
        for (DayPlan.Timeline t : plan.timelines) {
            DayDocs.Live live = docs.lives.get(t.index());
            client.threads.execute(() -> docs.play(live, start, end));
        }
        for (int n = 0; n < 20; n++) {
            String who = login(DayOne.Role.VIEWER, n);
            Random rnd = new Random(500 + n);
            at(signInMs + 30_000 + n * 1_000L, () -> {
                Client.Session s = waitFor(who);
                if (s != null) docs.read(s, rnd, end);
            });
        }
        for (int n = 150; n < 200; n++) {
            String who = login(DayOne.Role.BUSINESS, n);
            Random rnd = new Random(600 + n);
            at(signInMs + between(rnd, 0, 60_000), () -> compose(who, rnd));
        }
        busyMorning(signInMs);
        erd(signInMs);
        ioLists();
        for (int k = 1; k <= 3; k++) {
            String who = login(DayOne.Role.ADMIN, k);
            int first = k;
            at(signInMs + 20_000L * k, () -> export(who, first));
        }
    }

    // ---- the composer

    /** A 현업 writing new 현업 요구사항, one after another, as the composer page saves and asks for similar ones. */
    private void compose(String who, Random rnd) {
        Client.Session s = waitFor(who);
        if (s == null) return;
        JsonNode me = s.get("/api/auth/me").ok();
        long bizId = me.path("bizIds").get(0).asLong();
        int n = 0;
        while (running()) {
            String q = QUERIES[rnd.nextInt(QUERIES.length)];
            s.call("search", "GET", path("/search?q=" + enc(q)), null);
            if (!pause(between(rnd, 3_000, 8_000))) return;
            String name = q + " 처리 요청 " + who + "-" + (++n);
            String body = "";
            Long id = null;
            long lastSave = System.nanoTime();
            // the name over about 8 s, then the body over about 60 s; a pause in typing (every 3 s or so) asks for similar ones
            int pauses = 3 + 20;
            for (int p = 0; p < pauses; p++) {
                if (!pause(between(rnd, 2_000, 4_000))) return;
                if (p >= 3) body = body + " " + q + " 기준으로 " + QUERIES[rnd.nextInt(QUERIES.length)] + " 내역을 확인한다.";
                String typedName = p < 3 ? name.substring(0, Math.max(1, name.length() * (p + 1) / 3)) : name;
                if (!pause(400)) return;
                s.call("similar", "GET", path("/items/similar?types=BIZ_REQ,BA_REQ&name=" + enc(typedName) + "&text=" + enc(body.strip())
                        + (id == null ? "" : "&exclude=" + id)), null);
                if (p == 2 && id == null) {
                    Map<String, Object> values = new LinkedHashMap<>();
                    values.put("name", name);
                    values.put("biz", bizId);
                    Client.Res r = s.call("compose.create", "POST", path("/batch"), Map.of("creates", List.of(Map.of("type", "BIZ_REQ", "values", values))));
                    if (r.status() != 200 || !r.json().path("rejected").isEmpty()) {
                        rec.error(who + ": the composer's first save answered " + r.status() + " " + r.json());
                        return;
                    }
                    id = r.json().get("createdIds").get(0).asLong();
                    lastSave = System.nanoTime();
                } else if (id != null && System.nanoTime() - lastSave >= TimeUnit.SECONDS.toNanos(10)) {
                    save(s, who, id, body);
                    lastSave = System.nanoTime();
                }
            }
            if (id == null) continue;
            save(s, who, id, body);
            Map<String, Object> submit = new LinkedHashMap<>();
            submit.put("action", "SUBMIT");
            submit.put("text", null);
            submit.put("seenStatus", "작성중");
            submit.put("seenVersion", null);
            Client.Res r = s.call("compose.submit", "POST", "/api/items/" + id + "/flow", submit);
            if (r.status() == 200) rec.count("compose.submitted");
            else rec.error(who + ": 제출 answered " + r.status() + " " + r.json());
            if (!pause(between(rnd, 30_000, 90_000))) return;
        }
    }

    private void save(Client.Session s, String who, long id, String body) {
        Map<String, Object> doc = Map.of("type", "doc", "content", List.of(Map.of("type", "paragraph", "content", List.of(Map.of("type", "text", "text", body.strip())))));
        Map<String, Object> value = Map.of("doc", doc, "text", body.strip());
        Client.Res r = s.call("compose.save", "POST", path("/batch"), Map.of("edits", List.of(Map.of("itemId", id, "field", "fields.content", "value", value))));
        if (r.status() != 200 || !r.json().path("rejected").isEmpty()) rec.error(who + ": a composer save answered " + r.status() + " " + r.json());
    }

    private static String enc(String s) {
        return URLEncoder.encode(s, StandardCharsets.UTF_8);
    }

    // ---- the busy morning

    /** One kind of read at a mean rate, by a random signed-in person of the given roles, each when it comes (Poisson). */
    private void poisson(String metric, long seed, double perSecond, List<DayOne.Role> roles, long fromMs, java.util.function.BiConsumer<Client.Session, Random> read) {
        Random rnd = new Random(seed);
        List<String> who = new ArrayList<>();
        for (DayOne.Person p : DayOne.Person.cast()) if (roles.contains(p.role())) who.add(p.login());
        at(fromMs, () -> {
            while (pause((long) (-Math.log(1 - rnd.nextDouble()) * 1_000 / perSecond))) {
                Client.Session s = sessionOf.apply(who.get(rnd.nextInt(who.size())));
                if (s == null) continue;
                long seedNext = rnd.nextLong();
                client.threads.execute(() -> {
                    try {
                        read.accept(s, new Random(seedNext));
                    } catch (RuntimeException e) {
                        rec.error(metric + ": " + e);
                    }
                });
            }
        });
    }

    private void busyMorning(long signInMs) {
        var workers = List.of(DayOne.Role.BUSINESS, DayOne.Role.BA, DayOne.Role.DEV);
        var leads = List.of(DayOne.Role.BA, DayOne.Role.ADMIN);
        var builders = List.of(DayOne.Role.BA, DayOne.Role.DEV);
        poisson("search", 11, 1.0, workers, signInMs, (s, r) -> s.call("search", "GET", path("/search?q=" + enc(QUERIES[r.nextInt(QUERIES.length)])), null));
        poisson("doc.search", 12, 0.5, builders, signInMs,
                (s, r) -> s.call("doc.search", "GET", path("/documents/search?q=" + enc(QUERIES[r.nextInt(QUERIES.length)])), null));
        DayOne.Row[] baReqs = world.rows().get("BA_REQ");
        String[][] suggestions = {{"REQ_ITEM", "out", "SCREEN"}, {"REQ_ITEM", "out", "PROGRAM"}, {"REFINES", "in", "BIZ_REQ"}};
        poisson("link.suggest", 13, 0.5, List.of(DayOne.Role.BA), signInMs, (s, r) -> {
            String[] k = suggestions[r.nextInt(suggestions.length)];
            DayOne.Row row = baReqs[r.nextInt(baReqs.length)];
            s.call("link.suggest", "GET", "/api/items/" + row.id() + "/link-suggestions?type=" + k[0] + "&dir=" + k[1] + "&other=" + k[2], null);
        });
        poisson("status", 14, 1 / 10.0, leads, signInMs, (s, r) -> s.call("status", "GET", path("/status"), null));
        poisson("weekly", 15, 1 / 15.0, leads, signInMs, (s, r) -> s.call("weekly", "GET", path("/status/weekly"), null));
        poisson("weekly.export", 16, 1 / 60.0, leads, signInMs, (s, r) -> s.fetch("weekly.export", path("/status/weekly/export")));
        poisson("trace", 17, 1 / 20.0, builders, signInMs, (s, r) -> s.fetch("trace", path("/trace-matrix")));
    }

    // ---- ERD

    /** A second tab with an ERD open: its lists and the diagram followed, its drags and changes timed as they arrive. */
    final class ErdTab implements Client.Handler {
        final Client.Session s;
        final Client.Sock sock;
        volatile long diagram = -1;

        ErdTab(Client.Session s) {
            this.s = s;
            this.sock = client.new Sock(s, project, this, () -> {
                long d = diagram;
                if (d > 0) sock().send(Map.of("t", "dsub", "diagram", d));
            });
        }

        private Client.Sock sock() {
            return sock;
        }

        /** As DiagramStore loads: the lists subscribed, {@code dsub}, a barrier, then the GET. */
        void open(String type, long id, String metric) {
            long t0 = System.nanoTime();
            if (diagram > 0) sock.send(Map.of("t", "dunsub", "diagram", diagram));
            diagram = id;
            sock.sub(type);
            sock.send(Map.of("t", "dsub", "diagram", id));
            sock.barrier();
            s.fetch(metric + ".get", "/api/diagrams/" + id);
            rec.since(metric, t0);
        }

        @Override
        public void on(String type, String text, long at) {
            switch (type) {
                case "drag" -> {
                    JsonNode m = client.json.readTree(text);
                    JsonNode n = m.path("nodes").path(0);
                    Long sent = dragSent.get(n.path("item").asLong() + ":" + Math.round(n.path("x").asDouble() * 1_000));
                    if (sent != null) rec.add("erd.drag", (at - sent) / 1_000);
                }
                case "diagram" -> {
                    JsonNode m = client.json.readTree(text);
                    Long sent = putSent.get(m.path("by").asLong());
                    if (sent != null && m.path("by").asLong() != s.userId) rec.add("erd.moved", (at - sent) / 1_000);
                }
                case "error" -> rec.error(s.login + " (ERD): " + text);
                default -> {}
            }
        }
    }

    private void erd(long signInMs) {
        List<String> viewers = new ArrayList<>();
        for (int n = 20; n < 40; n++) viewers.add(login(DayOne.Role.VIEWER, n));
        for (int n = 4; n < 10; n++) viewers.add(login(DayOne.Role.ADMIN, n));
        for (int n = 0; n < 4; n++) viewers.add(login(DayOne.Role.BA, 60 + ERD_BIZ + 10 * n));
        for (int i = 0; i < viewers.size(); i++) {
            String who = viewers.get(i);
            Random rnd = new Random(700 + i);
            at(signInMs + between(rnd, 0, 30_000), () -> {
                Client.Session s = waitFor(who);
                if (s == null) return;
                ErdTab tab = new ErdTab(s);
                tab.sock.connect();
                socks.add(tab.sock);
                do tab.open("ENTITY", logical, "erd.open"); while (pause(between(rnd, 180_000, 300_000)));
            });
        }
        for (int k = 0; k < 3; k++) {
            String who = login(DayOne.Role.DEV, ERD_BIZ + 10 * k);
            Random rnd = new Random(800 + k);
            at(signInMs + between(rnd, 0, 20_000), () -> move(who, rnd));
        }
        for (int k = 3; k < 5; k++) {
            String who = login(DayOne.Role.DEV, ERD_BIZ + 10 * k);
            Random rnd = new Random(800 + k);
            at(signInMs + between(rnd, 0, 20_000), () -> relate(who, rnd));
        }
        // 업무 4's 물리 ERD: the browser probe opens it first, unplaced; these open it once it is stored
        for (int k = 0; k < 5; k++) {
            String who = login(DayOne.Role.BA, TABLE_BIZ + 10 * k);
            Random rnd = new Random(900 + k);
            at(signInMs, () -> {
                Client.Session s = waitFor(who);
                if (s == null) return;
                long id = -1;
                while (id < 0) {
                    JsonNode v = s.get(path("/diagrams/biz/" + biz[TABLE_BIZ] + "?type=TABLE")).json();
                    if (v.path("version").asLong() > 0) id = v.get("id").asLong();
                    else if (!pause(10_000)) return;
                }
                ErdTab tab = new ErdTab(s);
                tab.sock.connect();
                socks.add(tab.sock);
                do tab.open("TABLE", id, "erd.open.physical"); while (pause(between(rnd, 120_000, 240_000)));
            });
        }
    }

    /** A developer of the ERD's 업무 moving boxes: a 1 s drag, a message every 50 ms, then the places stored. */
    private void move(String who, Random rnd) {
        Client.Session s = waitFor(who);
        if (s == null) return;
        ErdTab tab = new ErdTab(s);
        tab.sock.connect();
        socks.add(tab.sock);
        tab.open("ENTITY", logical, "erd.open");
        int seq = 0;
        while (pause(between(rnd, 10_000, 20_000))) {
            long item = entities.get(rnd.nextInt(entities.size()));
            double x0 = 200 + rnd.nextInt(3_000), y = 200 + rnd.nextInt(2_000);
            double x = x0;
            for (int i = 0; i <= 20; i++) {
                x = x0 + 6 * i + (++seq % 1_000) / 1_000.0;
                dragSent.put(item + ":" + Math.round(x * 1_000), System.nanoTime());
                tab.sock.send(Map.of("t", "drag", "diagram", logical, "nodes", List.of(Map.of("item", item, "x", x, "y", y)), "end", i == 20));
                if (i < 20) DayOne.sleep(50);
            }
            putSent.put(s.userId, System.nanoTime());
            Client.Res r = s.call("erd.put", "PUT", "/api/diagrams/" + logical + "/nodes",
                    Map.of("nodes", List.of(Map.of("itemId", item, "x", x, "y", y, "hidden", false))));
            if (r.status() / 100 != 2) rec.error(who + ": PUT nodes answered " + r.status() + " " + r.json());
            else rec.count("erd.moves");
            if (dragSent.size() > 50_000) dragSent.clear();
        }
    }

    /** A developer of the ERD's 업무 changing relations: one added, its 차수 changed, an added one deleted. */
    private void relate(String who, Random rnd) {
        Client.Session s = waitFor(who);
        if (s == null) return;
        Deque<Long> mine = new ArrayDeque<>();
        int step = 0;
        while (pause(between(rnd, 20_000, 40_000))) {
            switch (step++ % 3) {
                case 0 -> {
                    long a = entities.get(rnd.nextInt(entities.size())), b = entities.get(rnd.nextInt(entities.size()));
                    if (a == b) continue;
                    Client.Res r = s.call("erd.rel.add", "POST", "/api/links", Map.of("type", "ERD_REL", "fromId", a, "toId", b, "attrs", Map.of("cardinality", "1:N")));
                    if (r.status() == 200) mine.add(r.json().get("id").asLong());
                    else if (r.status() != 409) rec.error(who + ": adding a 관계 answered " + r.status() + " " + r.json());
                }
                case 1 -> {
                    Long id = mine.peekLast();
                    if (id == null) continue;
                    Client.Res r = s.call("erd.rel.change", "PATCH", "/api/links/" + id, Map.of("attrs", Map.of("cardinality", "1:1")));
                    if (r.status() != 200) rec.error(who + ": changing a 관계 answered " + r.status() + " " + r.json());
                }
                default -> {
                    if (mine.size() < 2) continue;
                    long id = mine.pollFirst();
                    Client.Res r = s.call("erd.rel.delete", "DELETE", "/api/links/" + id, null);
                    if (r.status() != 200) rec.error(who + ": deleting a 관계 answered " + r.status() + " " + r.json());
                }
            }
        }
    }

    // ---- the drawing 화면's IO lists

    /** A tab with IO lists open: an {@code lt:} name it receives is timed from its send; its own batches from the ack. */
    final class IoTab implements Client.Handler {
        final Client.Session s;
        final Client.Sock sock;
        final Map<String, Long> pending = new ConcurrentHashMap<>();

        IoTab(Client.Session s) {
            this.s = s;
            this.sock = client.new Sock(s, project, this, () -> {});
        }

        @Override
        public void on(String type, String text, long at) {
            switch (type) {
                case "items" -> {
                    for (JsonNode it : client.json.readTree(text).path("items")) {
                        String name = it.path("name").asString();
                        if (!name.startsWith("lt:")) continue;
                        long sent = Long.parseLong(name.split(":")[1]);
                        if (sent >= start && ioSent.getOrDefault(it.get("id").asLong(), -1L) == sent) rec.add("io.propagation", (at - sent) / 1_000);
                    }
                }
                case "ack" -> {
                    Long sent = pending.remove(client.json.readTree(text).path("op").asString());
                    if (sent != null) rec.add("io.ack", (at - sent) / 1_000);
                }
                case "error" -> rec.error(s.login + " (IO list): " + text);
                default -> {}
            }
        }
    }

    private void ioLists() {
        // each drawing's two editors have its IO list open beside the 그림, from when they first sit down
        for (DayPlan.Timeline t : plan.drawings()) {
            for (DayPlan.Event e : t.events()) {
                if (!e.kind().equals("sit")) continue;
                String who = e.a().get(3).asString();
                at(e.atMs(), () -> {
                    Client.Session s = waitFor(who);
                    if (s == null) return;
                    IoTab tab = new IoTab(s);
                    tab.sock.connect();
                    socks.add(tab.sock);
                    tab.sock.subChild("SCREEN_IO", t.doc().id());
                    s.fetch("io.list", path("/items?type=SCREEN_IO&parent=" + t.doc().id()));
                });
            }
        }
        // one developer per 업무 renames an IO 항목 of the 업무's drawing 화면 every 5 to 10 s
        List<DayPlan.Timeline> drawings = plan.drawings();
        for (int b = 0; b < 10; b++) {
            String who = login(DayOne.Role.DEV, 90 + b);
            List<Long> screens = new ArrayList<>();
            for (int i = 0; i < drawings.size(); i++) if (i % 10 == b) screens.add(drawings.get(i).doc().id());
            Random rnd = new Random(1_000 + b);
            at(PLAN_START_MS + between(rnd, 0, 30_000), () -> {
                Client.Session s = waitFor(who);
                if (s == null) return;
                IoTab tab = new IoTab(s);
                tab.sock.connect();
                socks.add(tab.sock);
                for (long screen : screens) tab.sock.subChild("SCREEN_IO", screen);
                while (pause(between(rnd, 5_000, 10_000))) {
                    List<Long> io = ioOf.get(screens.get(rnd.nextInt(screens.size())));
                    long item = io.get(rnd.nextInt(io.size()));
                    String op = UUID.randomUUID().toString();
                    long sent = System.nanoTime();
                    ioSent.put(item, sent);
                    tab.pending.put(op, sent);
                    tab.sock.send(Map.of("t", "batch", "op", op, "project", project,
                            "batch", Map.of("edits", List.of(Map.of("itemId", item, "field", "name", "value", "lt:" + sent + ":" + s.userId)))));
                    rec.count("io.renames");
                }
            });
        }
    }

    /** When the plan's first typists and drawing editors sit down (rehearsalDay.test.ts START_MS). */
    static final long PLAN_START_MS = 150_000;

    // ---- the documents' export

    /** An admin exporting one 업무's 30 화면 documents as markdown every 2 minutes, a different 업무 each time. */
    private void export(String who, int first) {
        Client.Session s = waitFor(who);
        if (s == null) return;
        List<DayPlan.Doc> screens = new ArrayList<>(plan.docs.values()).subList(0, DayAdditions.CONTENT_SCREENS);
        int round = 0;
        do {
            int b = (first * 3 + round++) % 10;
            List<Long> ids = new ArrayList<>();
            for (int i = b; i < screens.size(); i += 10) ids.add(screens.get(i).id());
            post(s, "doc.export", path("/documents/export"), Map.of("type", "SCREEN", "itemIds", ids));
        } while (pause(120_000));
    }

    /** A POST whose answer is a file: read to its end and dropped. */
    private void post(Client.Session s, String metric, String path, Object body) {
        if (s.xsrf() == null) s.get("/actuator/health");
        var req = HttpRequest.newBuilder(URI.create(client.base + path)).timeout(Duration.ofSeconds(120))
                .POST(HttpRequest.BodyPublishers.ofString(client.json.writeValueAsString(body))).header("Content-Type", "application/json")
                .header("Cookie", s.cookieHeader()).header("X-XSRF-TOKEN", s.xsrf()).build();
        long t0 = System.nanoTime();
        try {
            HttpResponse<byte[]> r = s.client().send(req, HttpResponse.BodyHandlers.ofByteArray());
            rec.since(metric, t0);
            if (r.statusCode() != 200) rec.error(s.login + " POST " + path + " answered " + r.statusCode());
            else rec.count(metric + ".ok");
        } catch (IOException e) {
            rec.error(s.login + " POST " + path + ": " + e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    int connected() {
        return (int) socks.stream().filter(Client.Sock::connected).count();
    }
}
