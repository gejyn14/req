package req.support;

import java.net.http.WebSocket;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** A test WebSocket client on /ws. Every JSON message received waits in an inbox until a {@link #poll} takes it. */
public class TestWs implements AutoCloseable {

    private final JsonMapper json;
    private final List<JsonNode> inbox = new ArrayList<>();
    private final CompletableFuture<Integer> closeCode = new CompletableFuture<>();
    private WebSocket socket;

    TestWs(JsonMapper json) {
        this.json = json;
    }

    void attach(WebSocket socket) {
        this.socket = socket;
    }

    WebSocket.Listener listener() {
        return new WebSocket.Listener() {
            private final StringBuilder partial = new StringBuilder();

            @Override
            public void onOpen(WebSocket ws) {
                ws.request(1);
            }

            @Override
            public CompletionStage<?> onText(WebSocket ws, CharSequence data, boolean last) {
                partial.append(data);
                if (last) {
                    JsonNode node = json.readTree(partial.toString());
                    partial.setLength(0);
                    synchronized (TestWs.this) {
                        inbox.add(node);
                        TestWs.this.notifyAll();
                    }
                }
                ws.request(1);
                return null;
            }

            @Override
            public CompletionStage<?> onClose(WebSocket ws, int statusCode, String reason) {
                closed(statusCode);
                return null;
            }

            @Override
            public void onError(WebSocket ws, Throwable error) {
                closed(-1);
            }
        };
    }

    private synchronized void closed(int code) {
        closeCode.complete(code);
        notifyAll();
    }

    public void send(Map<String, Object> message) {
        sendText(json.writeValueAsString(message));
    }

    public void sendText(String text) {
        socket.sendText(text, true).orTimeout(10, TimeUnit.SECONDS).join();
    }

    /** The first received message of type {@code t}; fails when none arrives in time. */
    public JsonNode poll(String t, Duration timeout) {
        JsonNode n = pollOrNull(t, timeout);
        if (n == null) throw new AssertionError("no '" + t + "' message within " + timeout.toMillis() + "ms; inbox: " + inbox());
        return n;
    }

    /** The first received message of type {@code t}, or null when none arrives in time. */
    public synchronized JsonNode pollOrNull(String t, Duration timeout) {
        long deadline = System.nanoTime() + timeout.toNanos();
        while (true) {
            for (Iterator<JsonNode> it = inbox.iterator(); it.hasNext(); ) {
                JsonNode n = it.next();
                if (t.equals(n.path("t").asString())) {
                    it.remove();
                    return n;
                }
            }
            long left = deadline - System.nanoTime();
            if (left <= 0) return null;
            try {
                TimeUnit.NANOSECONDS.timedWait(this, left);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(e);
            }
        }
    }

    /** The oldest received message of any type; fails when none arrives in time. */
    public synchronized JsonNode next(Duration timeout) {
        long deadline = System.nanoTime() + timeout.toNanos();
        while (inbox.isEmpty()) {
            long left = deadline - System.nanoTime();
            if (left <= 0) throw new AssertionError("no message within " + timeout.toMillis() + "ms");
            try {
                TimeUnit.NANOSECONDS.timedWait(this, left);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(e);
            }
        }
        return inbox.remove(0);
    }

    public synchronized List<JsonNode> inbox() {
        return List.copyOf(inbox);
    }

    /** The close code the server sent; fails when the socket is still open after the timeout. */
    public int awaitClose(Duration timeout) {
        try {
            return closeCode.get(timeout.toMillis(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            throw new AssertionError("socket still open after " + timeout.toMillis() + "ms");
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    public boolean isClosed() {
        return closeCode.isDone();
    }

    @Override
    public void close() {
        if (closeCode.isDone()) return;
        socket.sendClose(WebSocket.NORMAL_CLOSURE, "").orTimeout(5, TimeUnit.SECONDS)
                .exceptionally(e -> null).join();
        socket.abort();
    }
}
