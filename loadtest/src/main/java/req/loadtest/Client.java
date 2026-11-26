package req.loadtest;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.net.http.WebSocketHandshakeException;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** The server as the web app talks to it: cookie sessions over REST, and one socket per signed-in user. */
final class Client {

    final URI base;
    final Recorder rec;
    final JsonMapper json = JsonMapper.builder().build();
    final ExecutorService threads = Executors.newVirtualThreadPerTaskExecutor();
    /** A few clients share the connections and sockets: one selector thread each. */
    private final HttpClient[] http = new HttpClient[Math.max(2, Runtime.getRuntime().availableProcessors())];
    /**
     * Sockets open through clients of their own. The JDK sends a handshake on a pooled keep-alive connection, and when
     * that request spends the connection's keep-alive budget (Tomcat's 100) the 101 says {@code Connection: upgrade,
     * close}, which the JDK refuses: 3 to 4 opens a run did so in R1. A browser opens each socket on a new connection.
     */
    private final HttpClient[] ws = new HttpClient[http.length];
    private final AtomicInteger next = new AtomicInteger();

    Client(URI base, Recorder rec) {
        this.base = base;
        this.rec = rec;
        for (int i = 0; i < http.length; i++) {
            http[i] = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(10)).executor(threads).build();
            ws[i] = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(10)).executor(threads).build();
        }
    }

    Session session(String login) {
        int i = Math.floorMod(next.getAndIncrement(), http.length);
        return new Session(login, http[i], ws[i]);
    }

    void close() {
        threads.shutdownNow();
    }

    record Res(String what, int status, JsonNode json) {
        JsonNode ok() {
            if (status / 100 != 2) throw new IllegalStateException(what + " answered " + status + " " + json);
            return json;
        }
    }

    /** One user's cookies; sends the CSRF header as the web app does. A timed call records its latency under its name. */
    final class Session {
        final String login;
        volatile long userId;
        private final HttpClient client;
        private final HttpClient sockets;
        private final Map<String, String> cookies = new ConcurrentHashMap<>();

        private Session(String login, HttpClient client, HttpClient sockets) {
            this.login = login;
            this.client = client;
            this.sockets = sockets;
        }

        /** The HTTP client this user's sockets open through. */
        HttpClient sockets() {
            return sockets;
        }

        Res get(String path) {
            return call(null, "GET", path, null);
        }

        /** The HTTP client this user's requests go through. */
        HttpClient client() {
            return client;
        }

        Res post(String path, Object body) {
            return call(null, "POST", path, body);
        }

        Res put(String path, Object body) {
            return call(null, "PUT", path, body);
        }

        /**
         * The answer parsed; {@code metric} null leaves it untimed. A 5xx is a server error; a failed exchange is an error
         * and throws.
         */
        Res call(String metric, String method, String path, Object body) {
            if (!method.equals("GET") && !cookies.containsKey("XSRF-TOKEN")) exchange(null, "GET", "/actuator/health", null);
            Res r = exchange(metric, method, path, body);
            if (path.equals("/api/auth/login") && r.status() == 200) userId = r.json().path("user").path("id").asLong();
            return r;
        }

        /** A GET read to its end and dropped, gzip-encoded as a browser asks for it; the status. */
        int fetch(String metric, String path) {
            var b = HttpRequest.newBuilder(URI.create(base + path)).timeout(Duration.ofSeconds(120)).GET()
                    .header("Accept", "application/json").header("Accept-Encoding", "gzip").header("Cookie", cookieHeader());
            long t0 = System.nanoTime();
            try {
                int status = client.send(b.build(), HttpResponse.BodyHandlers.discarding()).statusCode();
                if (metric != null) rec.since(metric, t0);
                status(path, status);
                return status;
            } catch (IOException e) {
                rec.error(login + " GET " + path + ": " + e);
                return -1;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return -1;
            }
        }

        String xsrf() {
            return cookies.get("XSRF-TOKEN");
        }

        String cookieHeader() {
            StringBuilder b = new StringBuilder();
            cookies.forEach((k, v) -> b.append(b.isEmpty() ? "" : "; ").append(k).append('=').append(v));
            return b.toString();
        }

        /**
         * During the restart drill, a request that finds the server down goes again a second later, as a person tries again
         * once the page is back. The server shuts down gracefully, so a failed exchange then is one it never answered.
         */
        private Res exchange(String metric, String method, String path, Object body) {
            for (int tries = 0; ; tries++) {
                var b = HttpRequest.newBuilder(URI.create(base + path)).timeout(Duration.ofSeconds(120))
                        .method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)))
                        .header("Accept", "application/json").header("Content-Type", "application/json");
                if (!cookies.isEmpty()) b.header("Cookie", cookieHeader());
                String token = cookies.get("XSRF-TOKEN");
                if (token != null) b.header("X-XSRF-TOKEN", token);
                long t0 = System.nanoTime();
                try {
                    HttpResponse<byte[]> res = client.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
                    if (metric != null) rec.since(metric, t0);
                    for (String c : res.headers().allValues("set-cookie")) keep(c);
                    status(method + " " + path, res.statusCode());
                    byte[] bytes = res.body();
                    JsonNode node = bytes.length > 0 && (bytes[0] == '{' || bytes[0] == '[') ? json.readTree(bytes) : json.missingNode();
                    return new Res(login + " " + method + " " + path, res.statusCode(), node);
                } catch (IOException e) {
                    rec.error(login + " " + method + " " + path + ": " + e);
                    // 60 tries: a restart that is not back within a minute fails the drill anyway
                    if (!rec.restarting || tries >= 60) throw new IllegalStateException(method + " " + path + " failed", e);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(e);
                }
                try {
                    Thread.sleep(1_000);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(e);
                }
            }
        }

        private void status(String what, int status) {
            if (status >= 500) {
                rec.serverErrors.incrementAndGet();
                rec.error(login + " " + what + " answered " + status);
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

    /** What a socket hands its owner: the message's {@code t}, its text and when it arrived ({@code System.nanoTime()}). */
    interface Handler {
        void on(String type, String text, long receivedNanos);
    }

    /**
     * A user's socket: hello, then the lists it subscribes to. Messages arrive one at a time. Closed by the server or the
     * network, it counts a disconnect and opens again a second later as the web client does, subscribing to its lists again;
     * {@code onOpen} runs after every hello (the bell asks for its count then).
     */
    final class Sock implements WebSocket.Listener {
        final Session session;
        private final Handler handler;
        private final Runnable onOpen;
        private final Set<String> lists = ConcurrentHashMap.newKeySet();
        /** Child lists ({@code TYPE:parent}), subscribed again with the others on every open. */
        private final Set<String> children = ConcurrentHashMap.newKeySet();
        private final ConcurrentLinkedQueue<CompletableFuture<Void>> pongs = new ConcurrentLinkedQueue<>();
        private final StringBuilder part = new StringBuilder();
        private final long project;
        private volatile CompletableFuture<Void> hello = new CompletableFuture<>();
        private volatile WebSocket ws;
        private volatile boolean closing;
        private volatile boolean open;
        private CompletableFuture<WebSocket> sending;

        Sock(Session session, long project, Handler handler, Runnable onOpen) {
            this.session = session;
            this.project = project;
            this.handler = handler;
            this.onOpen = onOpen;
        }

        void open() {
            String url = base.toString().replaceFirst("^http", "ws") + "/ws";
            hello = new CompletableFuture<>();
            WebSocket w = session.sockets.newWebSocketBuilder().header("Cookie", session.cookieHeader()).header("Origin", base.toString())
                    .connectTimeout(Duration.ofSeconds(10)).buildAsync(URI.create(url), this).orTimeout(30, TimeUnit.SECONDS).join();
            synchronized (this) {
                ws = w;
                sending = CompletableFuture.completedFuture(w);
            }
            open = true;
            send(Map.of("t", "hello", "build", "loadtest"));
            hello.orTimeout(30, TimeUnit.SECONDS).join();
            for (String type : lists) send(list("sub", type));
            for (String key : children) {
                Map<String, Object> m = list("sub", key.substring(0, key.indexOf(':')));
                m.put("parent", Long.parseLong(key.substring(key.indexOf(':') + 1)));
                send(m);
            }
            onOpen.run();
        }

        /** Opens, and after a failed open tries again in 0.5, 1, 2 and 4 s, then every 10 s, as the web app does. */
        void connect() {
            long[] backoff = {500, 1_000, 2_000, 4_000, 10_000};
            for (int attempt = 0; !closing; attempt++) {
                try {
                    open();
                    return;
                } catch (RuntimeException e) {
                    if (rec.restarting) rec.count("restart.failed-opens"); else rec.failedOpens.incrementAndGet();
                    rec.error("socket of " + session.login + " did not open: " + why(e));
                    try {
                        Thread.sleep(backoff[Math.min(attempt, backoff.length - 1)]);
                    } catch (InterruptedException stop) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
            }
        }

        /** A 101 can fail too: the JDK names the header it refused in the message. */
        static String why(Throwable e) {
            Throwable c = e instanceof CompletionException && e.getCause() != null ? e.getCause() : e;
            if (c instanceof WebSocketHandshakeException h) {
                return "the handshake answered " + h.getResponse().statusCode() + " " + h.getResponse().body() + " (" + h.getMessage() + ", "
                        + h.getResponse().headers().map() + ")";
            }
            return c.toString();
        }

        boolean connected() {
            return open && hello.isDone();
        }

        void sub(String type) {
            lists.add(type);
            send(list("sub", type));
            Map<String, Object> focus = list("focus", type);
            focus.put("item", null);
            focus.put("field", null);
            send(focus);
        }

        /** A child list, as the 그림 tab follows its 화면's IO 항목. */
        void subChild(String type, long parent) {
            children.add(type + ":" + parent);
            Map<String, Object> m = list("sub", type);
            m.put("parent", parent);
            send(m);
        }

        void unsub(String type) {
            lists.remove(type);
            send(list("unsub", type));
        }

        void focus(String type, long item, String field) {
            Map<String, Object> m = list("focus", type);
            m.put("item", item);
            m.put("field", field);
            send(m);
        }

        Map<String, Object> list(String t, String type) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("t", t);
            m.put("project", project);
            m.put("type", type);
            m.put("parent", null);
            return m;
        }

        /** In order: the next send starts when the one before it is done. */
        synchronized void send(Map<String, Object> m) {
            if (sending == null) return;
            String text = json.writeValueAsString(m);
            rec.count("ws.out");
            sending = sending.thenCompose(w -> w.sendText(text, true));
        }

        /**
         * Resolves once the server has handled everything sent before. A ping lost with a dropped socket goes again on the
         * new one, as DiagramStore loads again after a reconnect.
         */
        void barrier() {
            for (int tries = 0; ; tries++) {
                long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(60);
                while (!connected() && !closing && System.nanoTime() < until) {
                    try {
                        Thread.sleep(100);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new IllegalStateException(e);
                    }
                }
                var pong = new CompletableFuture<Void>();
                pongs.add(pong);
                send(Map.of("t", "ping"));
                try {
                    pong.orTimeout(30, TimeUnit.SECONDS).join();
                    return;
                } catch (CompletionException e) {
                    if (!(e.getCause() instanceof Dropped) || tries >= 3) throw e;
                }
            }
        }

        /** What a ping waiting on a socket that dropped answers. */
        static final class Dropped extends RuntimeException {
            Dropped() {
                super("the socket dropped", null, false, false);
            }
        }

        void close() {
            closing = true;
            WebSocket w = ws;
            if (w != null && open) w.sendClose(WebSocket.NORMAL_CLOSURE, "done").orTimeout(5, TimeUnit.SECONDS).exceptionally(e -> null).join();
        }

        @Override
        public void onOpen(WebSocket webSocket) {
            webSocket.request(Long.MAX_VALUE);
        }

        @Override
        public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
            part.append(data);
            if (!last) return null;
            String text = part.toString();
            part.setLength(0);
            long at = System.nanoTime();
            String t = typeOf(text);
            rec.count("ws.in." + t);
            try {
                switch (t) {
                    case "hello" -> hello.complete(null);
                    case "pong" -> {
                        CompletableFuture<Void> p = pongs.poll();
                        if (p != null) p.complete(null);
                    }
                    default -> handler.on(t, text, at);
                }
            } catch (RuntimeException e) {
                rec.error(session.login + ": handling " + t + " failed: " + e);
            }
            return null;
        }

        @Override
        public CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
            gone("closed " + statusCode + " " + reason);
            return null;
        }

        @Override
        public void onError(WebSocket webSocket, Throwable error) {
            gone("failed: " + error);
        }

        private void gone(String why) {
            if (!open) return;
            open = false;
            for (CompletableFuture<Void> p; (p = pongs.poll()) != null; ) p.completeExceptionally(new Dropped());
            if (closing) return;
            if (rec.restarting) rec.count("restart.disconnects"); else rec.disconnects.incrementAndGet();
            rec.error("socket of " + session.login + " " + why);
            threads.execute(() -> {
                try {
                    Thread.sleep(500);
                    connect();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            });
        }
    }

    /** The {@code t} of a server message: the server writes it first ({@code {"t":"items",…}}). */
    static String typeOf(String text) {
        if (!text.startsWith("{\"t\":\"")) return "?";
        int end = text.indexOf('"', 6);
        return end < 0 ? "?" : text.substring(6, end);
    }
}
