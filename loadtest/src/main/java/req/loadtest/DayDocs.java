package req.loadtest;

import java.net.URI;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.BitSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedDeque;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;
import tools.jackson.databind.JsonNode;

/**
 * The co-edited documents and drawings of the day (DayPlan), over {@code /ws/doc} as DocProvider speaks it. A plan's
 * events are replayed at their times by whoever sits in the seat; the people who only read come and go at random.
 * Every socket keeps which steps of its document it holds, so at the end each can be compared with the server's.
 */
final class DayDocs {

    static final long[] BACKOFF_MS = {500, 1_000, 2_000, 4_000, 10_000};
    /** A caret at the document's end, as y-tiptap writes relative positions: every reader's page paints it. */
    private static final String CARET_AT_END = "{\"anchor\":{\"type\":null,\"tname\":\"default\",\"item\":null,\"assoc\":0},"
            + "\"head\":{\"type\":null,\"tname\":\"default\",\"item\":null,\"assoc\":0}}";

    private final Client client;
    private final Recorder rec;
    private final DayPlan plan;
    private final Function<String, Client.Session> sessionOf;
    final List<Live> lives = new ArrayList<>();
    /** When a cause of a bell note was sent, by kind and item: MENTION, REPLY and TEXT_MENTION are timed from it. */
    final Map<String, Long> causes = new ConcurrentHashMap<>();
    final AtomicInteger disconnects = new AtomicInteger();
    final AtomicInteger reopened = new AtomicInteger();

    DayDocs(Client client, DayPlan plan, Function<String, Client.Session> sessionOf) {
        this.client = client;
        this.rec = client.rec;
        this.plan = plan;
        this.sessionOf = sessionOf;
        for (DayPlan.Timeline t : plan.timelines) lives.add(new Live(t));
    }

    /** One document's day as it runs: which steps went out when, and who has it open. */
    final class Live {
        final DayPlan.Timeline tl;
        final long[] sentAt;
        /** Steps handed to their seat so far, in plan order. */
        volatile int issued;
        final DocSocket[] seats;
        final List<DocSocket> members = new CopyOnWriteArrayList<>();
        final Map<Integer, CompletableFuture<Long>> threads = new ConcurrentHashMap<>();
        /** By step, its event's index. */
        final int[] stepEvents;

        Live(DayPlan.Timeline tl) {
            this.tl = tl;
            this.sentAt = new long[tl.steps()];
            this.seats = new DocSocket[tl.seats()];
            this.stepEvents = new int[tl.steps()];
            for (int i = 0; i < tl.events().size(); i++) if (tl.events().get(i).step() >= 0) stepEvents[tl.events().get(i).step()] = i;
        }

        long id() {
            return tl.doc().id();
        }

        /** A whole state that holds exactly what the server has been sent, when there is one: every step out, none held back. */
        DayPlan.Checkpoint exactState() {
            for (DocSocket m : members) if (!m.held.isEmpty()) return null;
            return tl.checkpointAt(issued);
        }
    }

    // ---- a socket of one document

    /** One person's socket of one document: DocProvider's part, with what it holds counted by step. */
    final class DocSocket extends DocLoad.Binary {
        final Live live;
        final DayPlan.Doc doc;
        final Client.Session s;
        final String metric;
        final BitSet has = new BitSet();
        /** Steps sent and not yet acknowledged, oldest first, with when each went. */
        final ConcurrentLinkedDeque<long[]> unacked = new ConcurrentLinkedDeque<>();
        /** Steps made while not live, to send after the next SYNCED, as DocProvider sends offline edits. */
        final ConcurrentLinkedDeque<Integer> held = new ConcurrentLinkedDeque<>();
        final int client;
        volatile boolean synced;
        volatile boolean writer;
        volatile boolean closing;
        volatile boolean editedSinceReadable;
        volatile int coveredBySnapshot;
        volatile long head;
        final AtomicInteger unknown = new AtomicInteger();
        private volatile WebSocket ws;
        private CompletableFuture<WebSocket> sending;
        private volatile CompletableFuture<Void> syncedNow = new CompletableFuture<>();
        private volatile long openedAt;
        private long clock;
        private int tries;
        /** Setup only: answered once the server has kept its content as a version. */
        final CompletableFuture<Boolean> compacted = new CompletableFuture<>();

        DocSocket(Live live, DayPlan.Doc doc, Client.Session s, String metric, int client) {
            this.live = live;
            this.doc = doc;
            this.s = s;
            this.metric = metric;
            this.client = client;
        }

        /** Opens and waits for SYNCED; tries again with DocProvider's backoff until it is in, or closing. */
        void open() {
            while (!closing) {
                try {
                    connect();
                    syncedNow.orTimeout(30, TimeUnit.SECONDS).join();
                    return;
                } catch (RuntimeException e) {
                    rec.error(s.login + ": document " + doc.id() + " did not open: " + Client.Sock.why(e));
                    DayOne.sleep(BACKOFF_MS[Math.min(tries++, BACKOFF_MS.length - 1)]);
                }
            }
        }

        private void connect() {
            synced = false;
            syncedNow = new CompletableFuture<>();
            openedAt = System.nanoTime();
            URI uri = URI.create(DayDocs.this.client.base.toString().replaceFirst("^http", "ws") + "/ws/doc/" + doc.id());
            WebSocket w = s.sockets().newWebSocketBuilder().header("Cookie", s.cookieHeader()).header("Origin", DayDocs.this.client.base.toString())
                    .connectTimeout(Duration.ofSeconds(10)).buildAsync(uri, this).orTimeout(30, TimeUnit.SECONDS).join();
            synchronized (this) {
                ws = w;
                sending = CompletableFuture.completedFuture(w);
            }
        }

        synchronized void send(byte[] m) {
            if (sending == null) return;
            rec.count("doc.out");
            sending = sending.thenCompose(w -> w.sendBinary(ByteBuffer.wrap(m), true)).exceptionally(e -> ws);
        }

        /** A change of this seat: out now when live, else held for the next sync. */
        void change(int step, byte[] update) {
            has.set(step);
            editedSinceReadable = true;
            if (synced && writer) sendStep(step, update);
            else held.add(step);
        }

        private void sendStep(int step, byte[] update) {
            unacked.add(new long[] {step, System.nanoTime()});
            send(DocLoad.message(0, out -> {
                DocLoad.varUint(out, 2);
                DocLoad.varBytes(out, update);
            }));
        }

        void claims(long user) {
            send(DocLoad.message(107, out -> {
                DocLoad.varUint(out, 1);
                DocLoad.varUint(out, user);
            }));
        }

        /** The caret, or in a drawing the selection and a drag, as the web app's awareness carries them; {@code lt} times its relay. */
        void awareness(String state) {
            var entries = new java.io.ByteArrayOutputStream();
            DocLoad.varUint(entries, 1);
            DocLoad.varUint(entries, client & 0xffffffffL);
            DocLoad.varUint(entries, ++clock);
            DocLoad.varBytes(entries, state.getBytes(StandardCharsets.UTF_8));
            send(DocLoad.message(1, out -> DocLoad.varBytes(out, entries.toByteArray())));
        }

        void readable(long seq) {
            if (!writer) return;
            editedSinceReadable = false;
            String json = live == null ? doc.readable() : live.tl.readableAt(live.issued);
            send(DocLoad.message(106, out -> {
                DocLoad.varUint(out, seq);
                DocLoad.varBytes(out, json.getBytes(StandardCharsets.UTF_8));
            }));
        }

        /** Leaves as DocProvider does: the readable copy when this writer changed something since the last, then the close. */
        void leave() {
            closing = true;
            if (live != null) live.members.remove(this);
            if (synced && writer && editedSinceReadable) readable(head);
            WebSocket w = ws;
            if (w != null) {
                synchronized (this) {
                    sending = sending.thenCompose(x -> x.sendClose(WebSocket.NORMAL_CLOSURE, "left"));
                }
            }
        }

        @Override
        void frame(byte[] frame, long at) {
            rec.count("doc.in");
            DocLoad.Reader r = new DocLoad.Reader(frame);
            while (r.more()) {
                int type = (int) r.varUint();
                switch (type) {
                    case 0 -> {
                        long step = r.varUint();
                        byte[] u = r.varBytes();
                        if (step == 0) continue;
                        received(u, at, step == 1);
                    }
                    case 1 -> {
                        byte[] a = r.varBytes();
                        if (synced) relayedAwareness(a, at);
                    }
                    case 2 -> {
                        r.varUint();
                        r.varBytes();
                        rec.error(s.login + ": document " + doc.id() + " refused a change");
                    }
                    case 3 -> { }
                    case 100 -> synced(r.varUint(), (r.varUint() & 1) == 1);
                    case 101 -> {
                        head = Math.max(head, r.varUint());
                        long[] u = unacked.poll();
                        if (u != null) rec.since("doc.ack", u[1]);
                    }
                    case 102 -> compact(r.varUint());
                    case 104 -> {
                        r.varUint();
                        boolean kept = r.varUint() == 1;
                        rec.count(kept ? "doc.compaction.kept" : "doc.compaction.refused");
                        compacted.complete(kept);
                    }
                    case 105 -> {
                        long seq = r.varUint();
                        head = Math.max(head, seq);
                        if (synced) readable(seq);
                    }
                    default -> {
                        rec.error(s.login + ": document " + doc.id() + " sent message " + type);
                        return;
                    }
                }
            }
        }

        private void received(byte[] u, long at, boolean whole) {
            if (live == null) return;
            ByteBuffer key = ByteBuffer.wrap(u);
            int[] step = DayDocs.this.plan.updates.get(key);
            if (step != null && step[0] == live.tl.index()) {
                if (synced && !has.get(step[1])) {
                    long sent = live.sentAt[step[1]];
                    if (sent > 0) rec.add(metric.equals("doc.open.reader") ? "doc.relay.reader" : live.tl.drawing() ? "drawing.relay" : "doc.relay",
                            (at - sent) / 1_000);
                }
                has.set(step[1]);
                return;
            }
            int[] state = DayDocs.this.plan.states.get(key);
            if (state != null && (state[0] == live.tl.index() || state[0] == -1)) {
                has.set(0, state[1]);
                coveredBySnapshot = Math.max(coveredBySnapshot, state[1]);
                return;
            }
            unknown.incrementAndGet();
            rec.count("doc.unknown." + (whole ? "state" : "update"));
        }

        private void relayedAwareness(byte[] a, long at) {
            String text = new String(a, StandardCharsets.UTF_8);
            int i = text.indexOf("\"lt\":");
            if (i < 0) return;
            int j = i + 5, k = j;
            while (k < text.length() && Character.isDigit(text.charAt(k))) k++;
            if (k > j) rec.add("drawing.drag", (at - Long.parseLong(text.substring(j, k))) / 1_000);
        }

        private void synced(long head, boolean canWrite) {
            this.head = Math.max(this.head, head);
            writer = canWrite;
            tries = 0;
            // the drill's reconnects, all at once on a server just up, are timed apart from the day's opens
            rec.since(rec.restarting ? "restart.doc.reopen" : metric, openedAt);
            if (live != null) {
                // what was sent and never answered goes again with what was made offline: Yjs takes a repeat as a no-op
                List<Integer> again = new ArrayList<>();
                for (long[] u : unacked) again.add((int) u[0]);
                unacked.clear();
                again.addAll(held);
                held.clear();
                if (canWrite) for (int step : again) sendStep(step, live.tl.events().get(eventOf(step)).update());
            }
            synced = true;
            syncedNow.complete(null);
        }

        private int eventOf(int step) {
            return live.stepEvents[step];
        }

        /** A whole state only when it holds exactly what the server has been sent; else the server asks again later. */
        private void compact(long seq) {
            if (!writer) return;
            DayPlan.Checkpoint c = live == null ? new DayPlan.Checkpoint(0, doc.base(), doc.vector()) : live.exactState();
            if (c == null) {
                rec.count("doc.compaction.declined");
                return;
            }
            rec.count("doc.compaction.answered");
            send(DocLoad.message(103, out -> {
                DocLoad.varUint(out, seq);
                DocLoad.varBytes(out, c.state());
                DocLoad.varBytes(out, c.vector());
            }));
        }

        @Override
        public CompletionStage<?> onClose(WebSocket w, int code, String reason) {
            gone("closed " + code + " " + reason);
            return null;
        }

        @Override
        public void onError(WebSocket w, Throwable error) {
            gone("failed: " + error);
        }

        private void gone(String why) {
            boolean was = synced;
            synced = false;
            syncedNow.completeExceptionally(new IllegalStateException(why));
            if (closing || !was) return;
            disconnects.incrementAndGet();
            for (long[] u : unacked) held.addFirst((int) u[0]);
            unacked.clear();
            DayDocs.this.client.threads.execute(() -> {
                DayOne.sleep(BACKOFF_MS[Math.min(tries++, BACKOFF_MS.length - 1)]);
                open();
                if (synced) reopened.incrementAndGet();
            });
        }
    }

    // ---- the day

    /** The person in each seat, by seat. */
    private final Map<Live, String[]> seatLogins = new ConcurrentHashMap<>();

    /** Replays the document's events at their times from {@code start} until {@code end} (System.nanoTime()). */
    void play(Live live, long start, long end) {
        String[] who = seatLogins.computeIfAbsent(live, l -> new String[l.tl.seats()]);
        if (live.tl.drawing()) {
            for (DayPlan.Event e : live.tl.events()) if (e.kind().equals("move")) drag(live, e, start, end);
        }
        for (DayPlan.Event e : live.tl.events()) {
            long at = start + TimeUnit.MILLISECONDS.toNanos(e.atMs());
            if (at >= end) return;
            DayOne.sleep((at - System.nanoTime()) / 1_000_000);
            try {
                event(live, who, e);
            } catch (RuntimeException ex) {
                rec.error("document " + live.id() + " " + e.kind() + ": " + ex);
            }
        }
    }

    private void event(Live live, String[] who, DayPlan.Event e) {
        long doc = live.id();
        JsonNode a = e.a();
        switch (e.kind()) {
            case "sit" -> {
                String login = a.get(3).asString();
                Client.Session s = sessionOf.apply(login);
                if (s == null) {
                    rec.error(login + " is not signed in to sit in document " + doc);
                    return;
                }
                who[e.seat()] = login;
                DocSocket k = new DocSocket(live, live.tl.doc(), s, live.tl.drawing() ? "drawing.open" : "doc.open", a.get(4).asInt());
                live.seats[e.seat()] = k;
                live.members.add(k);
                client.threads.execute(k::open);
            }
            case "leave" -> {
                DocSocket k = live.seats[e.seat()];
                live.seats[e.seat()] = null;
                who[e.seat()] = null;
                if (k != null) k.leave();
            }
            case "comment" -> {
                Client.Session s = sessionOf.apply(who[e.seat()]);
                int n = a.get(3).asInt();
                long mention = a.get(7).asLong();
                CompletableFuture<Long> thread = CompletableFuture.supplyAsync(() -> {
                    String body = "이 부분은 처리 기준을 다시 확인해 주세요.";
                    if (mention > 0) {
                        s.call("mention.picker", "GET", "/api/users?q=" + java.net.URLEncoder.encode("부하 시험", StandardCharsets.UTF_8), null);
                        s.call("mention.picker", "GET", "/api/users?q=" + java.net.URLEncoder.encode("부하 시험 d1", StandardCharsets.UTF_8), null);
                        body = "@[" + nameOf(mention) + "](user:" + mention + ") " + body;
                        causes.put("MENTION:" + doc, System.nanoTime());
                    }
                    Map<String, Object> anchor = new LinkedHashMap<>();
                    anchor.put("kind", "range");
                    anchor.put("start", a.get(4).asString());
                    anchor.put("end", a.get(5).asString());
                    anchor.put("quote", a.get(6).asString());
                    Map<String, Object> b = new LinkedHashMap<>();
                    b.put("field", null);
                    b.put("body", body);
                    b.put("anchor", anchor);
                    Client.Res r = s.call("comment.create", "POST", "/api/items/" + doc + "/comments", b);
                    if (r.status() != 200) {
                        rec.error(s.login + ": a range comment answered " + r.status() + " " + r.json());
                        return -1L;
                    }
                    rec.count("comment.create");
                    return r.json().get("id").asLong();
                }, client.threads);
                live.threads.put(n, thread);
            }
            case "reply" -> onThread(live, a.get(3).asInt(), sessionOf.apply(who[e.seat()]), (s, id) -> {
                causes.put("REPLY:" + doc, System.nanoTime());
                Client.Res r = s.call("comment.reply", "POST", "/api/threads/" + id + "/comments", Map.of("body", "확인했습니다. 기준은 일일 정산 기준입니다."));
                if (r.status() == 200) rec.count("comment.reply");
                else rec.error(s.login + ": a reply answered " + r.status() + " " + r.json());
            });
            case "resolve" -> onThread(live, a.get(3).asInt(), sessionOf.apply(who[e.seat()]), (s, id) -> {
                Client.Res r = s.call("comment.resolve", "POST", "/api/threads/" + id + "/resolve", null);
                if (r.status() == 200) rec.count("comment.resolve");
                else rec.error(s.login + ": a resolve answered " + r.status() + " " + r.json());
            });
            case "versions" -> {
                Client.Session s = sessionOf.apply(who[e.seat()]);
                client.threads.execute(() -> s.fetch("doc.versions", "/api/items/" + doc + "/document/versions"));
            }
            default -> change(live, who, e);
        }
    }

    private void change(Live live, String[] who, DayPlan.Event e) {
        DocSocket k = live.seats[e.seat()];
        int step = e.step();
        if (e.kind().equals("restore")) restoreFirstVersion(live, sessionOf.apply(who[e.seat()]));
        long now = System.nanoTime();
        live.sentAt[step] = now;
        live.issued = step + 1;
        if (k == null) {
            rec.error("document " + live.id() + ": step " + step + " has nobody in seat " + e.seat());
            return;
        }
        switch (e.kind()) {
            case "key" -> {
                k.change(step, e.update());
                k.awareness("{\"user\":{\"name\":\"" + k.s.login + "\",\"color\":\"#1971c2\"},\"cursor\":" + CARET_AT_END + "}");
            }
            case "chip" -> {
                k.claims(e.a().get(5).asLong());
                causes.put("TEXT_MENTION:" + live.id(), now);
                k.change(step, e.update());
            }
            case "join" -> {
                k.change(step, e.update());
                String from = e.a().get(6).asString();
                if (!from.isEmpty()) {
                    onThread(live, e.a().get(5).asInt(), k.s, (s, id) -> {
                        Map<String, Object> to = Map.of("kind", "range", "start", from, "end", e.a().get(7).asString(), "quote", e.a().get(8).asString());
                        JsonNode old = null;
                        for (JsonNode t : s.get("/api/items/" + live.id() + "/comments").ok()) if (t.get("id").asLong() == id) old = t.get("anchor");
                        if (old == null || old.isNull()) return;
                        Client.Res r = s.call("comment.anchor", "PUT", "/api/threads/" + id + "/anchor", Map.of("from", old, "to", to));
                        if (r.status() == 200) rec.count("comment.anchor");
                        else rec.error(s.login + ": moving an anchor answered " + r.status() + " " + r.json());
                    });
                }
            }
            case "restore" -> {
                k.change(step, e.update());
                client.threads.execute(() -> restored(live, k.s));
            }
            default -> k.change(step, e.update());
        }
    }

    private final Map<Long, Long> firstVersions = new ConcurrentHashMap<>();

    /** 버전 기록 opened and its first version read, as the panel shows it before 이 버전으로 되돌리기. */
    private void restoreFirstVersion(Live live, Client.Session s) {
        JsonNode versions = s.call("doc.versions", "GET", "/api/items/" + live.id() + "/document/versions", null).ok();
        if (versions.isEmpty()) {
            rec.error("document " + live.id() + " has no version to restore");
            return;
        }
        long v = versions.get(versions.size() - 1).get("id").asLong();
        firstVersions.put(live.id(), v);
        long t0 = System.nanoTime();
        var req = java.net.http.HttpRequest.newBuilder(URI.create(client.base + "/api/items/" + live.id() + "/document/versions/" + v)).GET()
                .header("Cookie", s.cookieHeader()).build();
        try {
            byte[] bytes = s.client().send(req, java.net.http.HttpResponse.BodyHandlers.ofByteArray()).body();
            rec.since("doc.version", t0);
            rec.count(Arrays.equals(bytes, live.tl.doc().base()) ? "doc.restore.first-version" : "doc.restore.other-version");
        } catch (java.io.IOException e) {
            rec.error("reading a version: " + e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private void restored(Live live, Client.Session s) {
        Long v = firstVersions.get(live.id());
        if (v == null) return;
        Client.Res r = s.call("doc.restored", "POST", "/api/items/" + live.id() + "/document/versions/" + v + "/restored", null);
        if (r.status() / 100 == 2) rec.count("doc.restored");
        else rec.error(s.login + ": restored answered " + r.status() + " " + r.json());
    }

    private void onThread(Live live, int n, Client.Session s, java.util.function.BiConsumer<Client.Session, Long> then) {
        CompletableFuture<Long> t = live.threads.get(n);
        if (t == null || s == null) return;
        t.thenAcceptAsync(id -> {
            if (id > 0) then.accept(s, id);
        }, client.threads);
    }

    /** The second before a move: the mover's selection and drag on awareness every 50 ms, as the 그림 tab sends them. */
    private void drag(Live live, DayPlan.Event e, long start, long end) {
        long from = start + TimeUnit.MILLISECONDS.toNanos(e.atMs() - 1_000);
        if (from >= end) return;
        long el = e.a().get(5).asLong();
        client.threads.execute(() -> {
            DayOne.sleep((from - System.nanoTime()) / 1_000_000);
            DocSocket k = live.seats[e.seat()];
            if (k == null || !k.synced) return;
            for (int i = 0; i < 20; i++) {
                k.awareness("{\"user\":{\"name\":\"" + k.s.login + "\",\"color\":\"#7048e8\"},\"drawing\":{\"sel\":[" + el + "],\"drag\":{\"" + el + "\":["
                        + (100 + 6 * i) + ",200]}},\"lt\":" + System.nanoTime() + "}");
                DayOne.sleep(50);
            }
        });
    }

    private final Map<Long, String> names = new ConcurrentHashMap<>();

    void names(Map<Long, String> byId) {
        names.putAll(byId);
    }

    private String nameOf(long user) {
        return names.getOrDefault(user, "부하 시험");
    }

    /** A VIEWER reading hot documents: one for 30 to 120 s, then another. */
    void read(Client.Session s, Random rnd, long end) {
        List<Live> hot = lives.stream().filter(l -> !l.tl.drawing()).toList();
        while (System.nanoTime() < end) {
            Live live = hot.get(rnd.nextInt(hot.size()));
            DocSocket k = new DocSocket(live, live.tl.doc(), s, "doc.open.reader", 4_000_000 + rnd.nextInt(1_000_000));
            live.members.add(k);
            k.open();
            long stay = 30_000 + rnd.nextInt(90_000);
            DayOne.sleep(Math.min(stay, (end - System.nanoTime()) / 1_000_000));
            if (System.nanoTime() >= end) return;
            k.leave();
            DayOne.sleep(2_000 + rnd.nextInt(3_000));
        }
    }

    // ---- at the end: every open copy against the server's

    record Check(int documents, int steps, int lost, int differ, int unknown, int members) {}

    /**
     * Waits for the acknowledgements, then joins each document afresh and compares what the server holds with every step
     * that was sent (none may be missing) and with what each open socket holds (each must hold the same).
     */
    Check verify(Client.Session admin) {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(60);
        while (System.nanoTime() < until && lives.stream().anyMatch(l -> l.members.stream().anyMatch(m -> !m.unacked.isEmpty() || !m.held.isEmpty()))) {
            DayOne.sleep(200);
        }
        DayOne.sleep(2_000);
        int lost = 0, differ = 0, unknown = 0, steps = 0, members = 0;
        for (Live live : lives) {
            DocSocket server = new DocSocket(live, live.tl.doc(), admin, "verify.open", 5_000_000 + live.tl.index());
            server.open();
            steps += live.issued;
            BitSet missing = new BitSet();
            missing.set(0, live.issued);
            missing.andNot(server.has);
            lost += missing.cardinality();
            if (!missing.isEmpty()) rec.error("document " + live.id() + ": the server lacks steps " + missing);
            unknown += server.unknown.get();
            for (DocSocket m : live.members) {
                if (!m.synced) continue;
                members++;
                if (!m.has.equals(server.has)) {
                    differ++;
                    BitSet d = (BitSet) m.has.clone();
                    d.xor(server.has);
                    rec.error("document " + live.id() + ": " + m.s.login + " holds other steps than the server: " + d);
                }
            }
            server.leave();
        }
        return new Check(lives.size(), steps, lost, differ, unknown, members);
    }

    Map<Long, DayPlan.Doc> planDocs() {
        return plan.docs;
    }

    /** Every open document socket in sync again (after the restart drill). */
    boolean allSynced() {
        for (Live l : lives) for (DocSocket m : l.members) if (!m.closing && !m.synced) return false;
        return true;
    }

    int openSockets() {
        int n = 0;
        for (Live l : lives) for (DocSocket m : l.members) if (m.synced) n++;
        return n;
    }

    /** The sockets that mean to be open: not leaving. */
    int wantedSockets() {
        int n = 0;
        for (Live l : lives) for (DocSocket m : l.members) if (!m.closing) n++;
        return n;
    }

    // ---- setup: each document's content, written by its owner

    static final class Setup {
        private final DayOne day;
        private final Client client;
        private final Client.Session admin;
        private final long project;
        private final DayPlan plan;

        Setup(DayOne day, Client client, Client.Session admin, long project, DayPlan plan) {
            this.day = day;
            this.client = client;
            this.admin = admin;
            this.project = project;
            this.plan = plan;
        }

        /**
         * Each document gets its content as one update, its readable copy when the server asks, and its first version when
         * the server compacts it a minute later. A document that has content already is left as it is.
         */
        void run() {
            long t0 = System.nanoTime();
            Map<Long, String> owners = owners();
            DayDocs docs = new DayDocs(client, plan, login -> null);
            Map<String, Client.Session> sessions = new ConcurrentHashMap<>();
            AtomicInteger written = new AtomicInteger(), skipped = new AtomicInteger(), versions = new AtomicInteger();
            day.parallel(new ArrayList<>(plan.docs.values()), 200, d -> {
                Client.Session s = sessions.computeIfAbsent(owners.get(d.id()), login -> {
                    Client.Session x = client.session(login);
                    x.post("/api/auth/login", Map.of("login", login, "password", DayOne.PASSWORD)).ok();
                    return x;
                });
                DocSocket k = docs.new DocSocket(null, d, s, "setup.doc.open", (int) (1_000_000 + d.id() % 1_000_000));
                k.open();
                if (k.head > 0) {
                    skipped.incrementAndGet();
                    k.leave();
                    return null;
                }
                if (!k.writer) throw new IllegalStateException(s.login + " may not write document " + d.id());
                k.send(DocLoad.message(0, out -> {
                    DocLoad.varUint(out, 2);
                    DocLoad.varBytes(out, d.base());
                }));
                written.incrementAndGet();
                try {
                    if (k.compacted.get(150, TimeUnit.SECONDS)) versions.incrementAndGet();
                } catch (Exception e) {
                    client.rec.error("document " + d.id() + ": no version within 150 s");
                }
                k.leave();
                return null;
            });
            DayOne.log("setup docs: %d written, %d had content, %d first versions kept, in %,d s", written.get(), skipped.get(), versions.get(), ms(t0) / 1000);
            if (client.rec.errors.get() > 0) client.rec.errorSamples().forEach(e -> DayOne.log("  %s", e));
        }

        /** Each document's owner (who made the item), by item id. */
        private Map<Long, String> owners() {
            Map<Long, String> logins = new java.util.HashMap<>();
            for (JsonNode u : admin.get("/api/admin/users").ok()) logins.put(u.get("id").asLong(), u.get("login").asString());
            Map<Long, String> out = new java.util.HashMap<>();
            for (String type : List.of("SCREEN", "PROCESS")) {
                for (JsonNode it : admin.get("/api/projects/" + project + "/items?type=" + type).ok().get("items")) {
                    long id = it.get("id").asLong();
                    if (plan.docs.containsKey(id)) out.put(id, logins.get(it.get("createdBy").asLong()));
                }
            }
            return out;
        }
    }

    private static long ms(long sinceNanos) {
        return (System.nanoTime() - sinceNanos) / 1_000_000;
    }
}
