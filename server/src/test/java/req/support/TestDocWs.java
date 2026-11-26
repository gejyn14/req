package req.support;

import java.io.ByteArrayOutputStream;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import req.doc.YProtocol;
import req.doc.YProtocol.Message;

/** A test client on /ws/doc/{itemId}. Every message received (several may share a frame) waits in an inbox until taken. */
public class TestDocWs implements AutoCloseable {

    private final List<Message> inbox = new ArrayList<>();
    private final CompletableFuture<Integer> closeCode = new CompletableFuture<>();
    private WebSocket socket;

    void attach(WebSocket socket) {
        this.socket = socket;
    }

    WebSocket.Listener listener() {
        return new WebSocket.Listener() {
            private final ByteArrayOutputStream partial = new ByteArrayOutputStream();

            @Override
            public void onOpen(WebSocket ws) {
                ws.request(1);
            }

            @Override
            public CompletionStage<?> onBinary(WebSocket ws, ByteBuffer data, boolean last) {
                byte[] b = new byte[data.remaining()];
                data.get(b);
                partial.writeBytes(b);
                if (last) {
                    List<Message> messages = YProtocol.readAll(partial.toByteArray());
                    partial.reset();
                    synchronized (TestDocWs.this) {
                        inbox.addAll(messages);
                        TestDocWs.this.notifyAll();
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

    public void send(byte[] message) {
        socket.sendBinary(ByteBuffer.wrap(message), true).orTimeout(10, TimeUnit.SECONDS).join();
    }

    /** The first received message of the type; fails when none arrives in time. */
    public <T extends Message> T poll(Class<T> type, Duration timeout) {
        T m = pollOrNull(type, timeout);
        if (m == null) throw new AssertionError("no " + type.getSimpleName() + " within " + timeout.toMillis() + "ms; inbox: " + inbox());
        return m;
    }

    public synchronized <T extends Message> T pollOrNull(Class<T> type, Duration timeout) {
        long deadline = System.nanoTime() + timeout.toNanos();
        while (true) {
            for (Iterator<Message> it = inbox.iterator(); it.hasNext(); ) {
                Message m = it.next();
                if (type.isInstance(m)) {
                    it.remove();
                    return type.cast(m);
                }
            }
            long left = deadline - System.nanoTime();
            if (left <= 0 || closeCode.isDone()) return null;
            try {
                TimeUnit.NANOSECONDS.timedWait(this, left);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(e);
            }
        }
    }

    /** Takes every message up to and including the first of the type, in the order they came. */
    public synchronized List<Message> until(Class<? extends Message> type, Duration timeout) {
        long deadline = System.nanoTime() + timeout.toNanos();
        while (inbox.stream().noneMatch(type::isInstance)) {
            long left = deadline - System.nanoTime();
            if (left <= 0) throw new AssertionError("no " + type.getSimpleName() + " within " + timeout.toMillis() + "ms; inbox: " + inbox);
            try {
                TimeUnit.NANOSECONDS.timedWait(this, left);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(e);
            }
        }
        List<Message> out = new ArrayList<>();
        while (true) {
            Message m = inbox.remove(0);
            out.add(m);
            if (type.isInstance(m)) return out;
        }
    }

    public synchronized List<Message> inbox() {
        return List.copyOf(inbox);
    }

    public synchronized void clear() {
        inbox.clear();
    }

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

    /** Drops the connection with no close handshake, as a crashed tab or a pulled cable does. */
    public void drop() {
        socket.abort();
    }

    @Override
    public void close() {
        if (closeCode.isDone()) return;
        socket.sendClose(WebSocket.NORMAL_CLOSURE, "").orTimeout(5, TimeUnit.SECONDS).exceptionally(e -> null).join();
        socket.abort();
    }
}
