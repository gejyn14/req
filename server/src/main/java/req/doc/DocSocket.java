package req.doc;

import jakarta.servlet.http.HttpSession;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.nio.ByteBuffer;
import java.util.Map;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.util.unit.DataSize;
import org.springframework.web.socket.BinaryMessage;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.BinaryWebSocketHandler;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.doc.DocRepository.Facts;
import req.doc.DocRoom.Member;
import req.doc.YProtocol.Awareness;
import req.doc.YProtocol.Compact;
import req.doc.YProtocol.Mentions;
import req.doc.YProtocol.Message;
import req.doc.YProtocol.QueryAwareness;
import req.doc.YProtocol.Readable;
import req.doc.YProtocol.SyncStep1;
import req.doc.YProtocol.SyncStep2;
import req.doc.YProtocol.Update;
import req.sync.HandshakeAuth;
import req.sync.Outbound;
import req.sync.SyncMessages;

/**
 * /ws/doc/{itemId}: one co-edited document, binary messages of {@link YProtocol}. Anyone signed in may join a live item
 * whose type has a document; the stored state is sent at once. A socket's messages are handled one at a time on its
 * own thread. The user is read again for every message (4401 once they may not sign in). Close codes: 4404 no such
 * document (or it was deleted), 4429 too many messages, 1007 bytes that are not a message, 1009 a message over
 * {@code req.doc.max-message-size}.
 */
@Component
public class DocSocket extends BinaryWebSocketHandler {

    private static final Logger log = LoggerFactory.getLogger(DocSocket.class);
    private static final String CONN = DocSocket.class.getName() + ".conn";
    static final String PATH = "/ws/doc/";

    private static final class Conn {
        final long userId;
        final long itemId;
        Outbound out;
        Member member;
        ByteArrayOutputStream pending;

        Conn(long userId, long itemId) {
            this.userId = userId;
            this.itemId = itemId;
        }
    }

    private final DocRooms rooms;
    private final DocService docs;
    private final UserDirectory users;
    private final int sendTimeLimitMs;
    private final int queueLimit;
    private final int maxMessageBytes;

    public DocSocket(DocRooms rooms, DocService docs, UserDirectory users, @Value("${req.sync.send-time-limit-ms:5000}") int sendTimeLimitMs,
            @Value("${req.doc.queue-limit:2000}") int queueLimit, @Value("${req.doc.max-message-size:8MB}") DataSize maxMessageSize) {
        this.rooms = rooms;
        this.docs = docs;
        this.users = users;
        this.sendTimeLimitMs = sendTimeLimitMs;
        this.queueLimit = queueLimit;
        this.maxMessageBytes = (int) Math.min(Integer.MAX_VALUE, maxMessageSize.toBytes());
    }

    @Override
    public boolean supportsPartialMessages() {
        return true;
    }

    static Long itemIdOf(URI uri) {
        String path = uri == null ? "" : uri.getPath();
        if (!path.startsWith(PATH)) return null;
        String rest = path.substring(PATH.length());
        if (!rest.matches("[1-9][0-9]{0,17}")) return null;
        return Long.parseLong(rest);
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession ws) {
        Map<String, Object> attrs = ws.getAttributes();
        long userId = (Long) attrs.get(HandshakeAuth.USER_ID);
        String httpSessionId = (String) attrs.get(HandshakeAuth.HTTP_SESSION_ID);
        HttpSession http = (HttpSession) attrs.remove(HandshakeAuth.HTTP_SESSION);
        Long itemId = itemIdOf(ws.getUri());
        Conn c = new Conn(userId, itemId == null ? 0 : itemId);
        c.out = new Outbound(ws, userId, httpSessionId, sendTimeLimitMs, queueLimit, o -> rooms.leave(o, c.itemId));
        attrs.put(CONN, c);
        if (!HandshakeAuth.stillCurrent(http, httpSessionId)) {
            c.out.close(SyncMessages.SESSION_EXPIRED);
            return;
        }
        Optional<UserPrincipal> u = user(c);
        if (u.isEmpty()) return;
        try {
            Optional<Facts> facts = itemId == null ? Optional.empty() : docs.documentOf(itemId);
            if (facts.isEmpty()) {
                c.out.close(DocRooms.GONE);
                return;
            }
            docs.ensure(itemId);
            c.member = rooms.join(c.out, u.get(), facts.get());
        } catch (RuntimeException e) {
            log.error("Opening document {} for user {} failed", itemId, userId, e);
            c.out.close(CloseStatus.SERVER_ERROR);
        }
    }

    @Override
    public void afterConnectionClosed(WebSocketSession ws, CloseStatus status) {
        if (ws.getAttributes().get(CONN) instanceof Conn c) c.out.closed();
    }

    @Override
    protected void handleBinaryMessage(WebSocketSession ws, BinaryMessage part) {
        if (!(ws.getAttributes().get(CONN) instanceof Conn c) || c.out.isClosed()) return;
        ByteBuffer payload = part.getPayload();
        int had = c.pending == null ? 0 : c.pending.size();
        if (had + payload.remaining() > maxMessageBytes) {
            c.pending = null;
            c.out.close(CloseStatus.TOO_BIG_TO_PROCESS);
            return;
        }
        byte[] bytes = new byte[payload.remaining()];
        payload.get(bytes);
        if (!part.isLast()) {
            if (c.pending == null) c.pending = new ByteArrayOutputStream();
            c.pending.writeBytes(bytes);
            return;
        }
        if (c.pending != null) {
            c.pending.writeBytes(bytes);
            bytes = c.pending.toByteArray();
            c.pending = null;
        }
        handle(c, bytes);
    }

    private Optional<UserPrincipal> user(Conn c) {
        Optional<UserPrincipal> u = users.find(c.userId).filter(p -> !p.mustChangePassword());
        if (u.isEmpty()) c.out.close(SyncMessages.SESSION_EXPIRED);
        return u;
    }

    private void handle(Conn c, byte[] frame) {
        Member m = c.member;
        if (m == null) return;
        Optional<UserPrincipal> user = user(c);
        if (user.isEmpty()) return;
        UserPrincipal u = user.get();
        if (!m.messages.tryTake(System.nanoTime())) {
            c.out.close(DocRooms.TOO_FAST);
            return;
        }
        try {
            Message message = YProtocol.read(frame);
            switch (message) {
                case Update(byte[] update) -> rooms.write(m, u, update);
                case SyncStep2(byte[] update) -> rooms.write(m, u, update);
                case Awareness(var entries) -> rooms.awareness(m, entries);
                case QueryAwareness q -> rooms.queryAwareness(m);
                case Compact k -> rooms.compact(m, u, k);
                case Readable r -> rooms.readable(m, u, r);
                case Mentions(var users) -> rooms.mentions(m, u, users);
                case SyncStep1 s -> { } // the stored state went out when the socket opened
                default -> c.out.close(CloseStatus.BAD_DATA); // a message only the server sends
            }
        } catch (YFormatException e) {
            log.warn("Document {}: user {} sent bytes that are not a message: {}", c.itemId, c.userId, e.getMessage());
            c.out.close(CloseStatus.BAD_DATA);
        } catch (RuntimeException e) {
            log.error("Document {}: a message of user {} failed", c.itemId, c.userId, e);
            c.out.close(CloseStatus.SERVER_ERROR);
        }
    }
}
