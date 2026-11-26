package req.sync;

import jakarta.websocket.Session;
import java.io.IOException;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.adapter.NativeWebSocketSession;
import org.springframework.web.socket.handler.ConcurrentWebSocketSessionDecorator;
import org.springframework.web.socket.handler.ConcurrentWebSocketSessionDecorator.OverflowStrategy;

/**
 * The sending side of one socket. {@link #send} only enqueues: a bounded FIFO is drained by this socket's own virtual
 * thread through a {@link ConcurrentWebSocketSessionDecorator}, so a slow client blocks nobody else and gets its
 * messages in order. A full queue, a failed send, or (checked by {@link ListHub}) a send running past the time limit
 * closes the socket. The document sockets (req.doc) send binary messages through the same queue.
 */
public final class Outbound {

    private static final Logger log = LoggerFactory.getLogger(Outbound.class);
    private static final int BUFFER_SIZE_LIMIT = 2 * 1024 * 1024;
    /** Tomcat's limit on one blocking write (default 20s); set to the send limit so a stuck write fails as soon. */
    private static final String TOMCAT_BLOCKING_SEND_TIMEOUT = "org.apache.tomcat.websocket.BLOCKING_SEND_TIMEOUT";
    private static final TextMessage STOP = new TextMessage("");

    private final ConcurrentWebSocketSessionDecorator socket;
    private final long userId;
    private final String httpSessionId;
    private final int sendTimeLimitMs;
    private final BlockingQueue<WebSocketMessage<?>> queue;
    private final Consumer<Outbound> onClosed;
    private final AtomicBoolean closed = new AtomicBoolean();

    /** {@code onClosed} runs once, on whichever thread closes this. */
    public Outbound(WebSocketSession session, long userId, String httpSessionId, int sendTimeLimitMs, int queueLimit,
            Consumer<Outbound> onClosed) {
        if (session instanceof NativeWebSocketSession n && n.getNativeSession(Session.class) instanceof Session s) {
            s.getUserProperties().put(TOMCAT_BLOCKING_SEND_TIMEOUT, (long) sendTimeLimitMs);
        }
        this.socket = new ConcurrentWebSocketSessionDecorator(session, sendTimeLimitMs, BUFFER_SIZE_LIMIT, OverflowStrategy.TERMINATE);
        this.userId = userId;
        this.httpSessionId = httpSessionId;
        this.sendTimeLimitMs = sendTimeLimitMs;
        this.queue = new LinkedBlockingQueue<>(queueLimit);
        this.onClosed = onClosed;
        Thread.ofVirtual().name("ws-send-" + session.getId()).start(this::drain);
    }

    public String id() {
        return socket.getId();
    }

    public long userId() {
        return userId;
    }

    public String httpSessionId() {
        return httpSessionId;
    }

    public boolean isClosed() {
        return closed.get();
    }

    /** Never blocks. */
    public void send(WebSocketMessage<?> m) {
        if (closed.get()) return;
        if (!queue.offer(m)) terminate("outbound queue full");
    }

    /** True while one send has been running for longer than the time limit. */
    public boolean stalled() {
        return socket.getTimeSinceSendStarted() > sendTimeLimitMs;
    }

    public void terminate(String reason) {
        if (closed.get()) return;
        log.warn("Closing WebSocket {} of user {}: {}", id(), userId, reason);
        close(CloseStatus.SESSION_NOT_RELIABLE);
    }

    /** Stops sending and closes the socket; the close runs on its own thread because it can block behind a stuck send. */
    public void close(CloseStatus status) {
        if (!stop()) return;
        Thread.ofVirtual().name("ws-close-" + id()).start(() -> {
            try {
                socket.close(status);
            } catch (IOException | RuntimeException e) {
                log.debug("Closing WebSocket {} failed: {}", id(), e.toString());
            }
        });
    }

    /**
     * Stops sending and closes the socket on the calling thread, so the close frame is out before the caller goes on.
     * Goes straight to the socket: the decorator would turn the status into SESSION_NOT_RELIABLE while a send is stuck.
     */
    public void closeNow(CloseStatus status) {
        if (!stop()) return;
        try {
            socket.getDelegate().close(status);
        } catch (IOException | RuntimeException e) {
            log.debug("Closing WebSocket {} failed: {}", id(), e.toString());
        }
    }

    /** The socket is already closed: stop sending. */
    public void closed() {
        stop();
    }

    private boolean stop() {
        if (!closed.compareAndSet(false, true)) return false;
        queue.clear();
        queue.offer(STOP);
        onClosed.accept(this);
        return true;
    }

    private void drain() {
        try {
            while (true) {
                WebSocketMessage<?> m = queue.take();
                if (closed.get()) return;
                socket.sendMessage(m);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (IOException | RuntimeException e) {
            if (socket.isOpen()) terminate("send failed: " + e);
            else closed();
        }
    }
}
