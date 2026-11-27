package req.sync;

import jakarta.servlet.http.HttpSession;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletionException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.util.unit.DataSize;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.config.WebConfig.BuildId;
import req.item.Batch;
import req.item.ItemService;
import req.project.ProjectRepository;
import req.sync.SyncMessages.ClientMessage;
import tools.jackson.databind.JsonNode;

/**
 * The /ws protocol (see {@link SyncMessages}). A socket's messages are handled one at a time, in order, on its own
 * thread; batches run {@link ItemService#apply} right here. The first message must be {@code hello}. The user is read
 * again for every message, so role and 업무 changes apply at once and a deactivated user's socket closes with 4401.
 * A bad message is answered with INVALID_MESSAGE and the socket stays open.
 *
 * <p>The sender receives the {@code items} broadcast of its own batch before the {@code ack}; clients map temp ids on
 * ack and dedupe by real id. This holds because the commit's listener queues {@code items} on this socket's FIFO
 * inside {@link ItemService#apply}, and the ack is queued after it returns.
 *
 * <p>Frames arrive in parts and are joined here up to {@code req.sync.max-message-size}, so the container keeps its
 * small per-socket buffer (Tomcat allocates the whole buffer for every socket); a longer message closes the socket
 * with 1009.
 */
@Component
public class SyncHandler extends TextWebSocketHandler {

    private static final Logger log = LoggerFactory.getLogger(SyncHandler.class);
    private static final String CONN = SyncHandler.class.getName() + ".conn";
    private static final String DEV_BUILD = "dev";
    private static final int MAX_OP_LENGTH = 100;
    /** A focus's field is shown to every viewer of the list: longer ones are cut, never fanned out whole. */
    static final int MAX_FOCUS_FIELD_LENGTH = 100;

    /** Per-socket state, touched only by the socket's message thread except {@code out}. */
    private static final class Conn {
        final Outbound out;
        final long userId;
        boolean greeted;
        StringBuilder pending = new StringBuilder();

        Conn(Outbound out, long userId) {
            this.out = out;
            this.userId = userId;
        }
    }

    private final ListHub hub;
    private final DiagramHub diagrams;
    private final PresenceTracker presence;
    private final OpDedup dedup;
    private final SyncMessages messages;
    private final ItemService items;
    private final UserDirectory directory;
    private final ProjectRepository projects;
    private final String build;
    private final int maxMessageChars;

    public SyncHandler(ListHub hub, DiagramHub diagrams, PresenceTracker presence, OpDedup dedup, SyncMessages messages, ItemService items,
            UserDirectory directory, ProjectRepository projects, BuildId build,
            @Value("${req.sync.max-message-size:8MB}") DataSize maxMessageSize) {
        this.hub = hub;
        this.diagrams = diagrams;
        this.presence = presence;
        this.dedup = dedup;
        this.messages = messages;
        this.items = items;
        this.directory = directory;
        this.projects = projects;
        this.build = build.value();
        this.maxMessageChars = (int) Math.min(Integer.MAX_VALUE, maxMessageSize.toBytes());
    }

    @Override
    public boolean supportsPartialMessages() {
        return true;
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession ws) {
        Map<String, Object> attrs = ws.getAttributes();
        long userId = (Long) attrs.get(HandshakeAuth.USER_ID);
        String httpSessionId = (String) attrs.get(HandshakeAuth.HTTP_SESSION_ID);
        HttpSession http = (HttpSession) attrs.remove(HandshakeAuth.HTTP_SESSION);
        Outbound out = hub.open(ws, userId, httpSessionId, this::depart);
        attrs.put(CONN, new Conn(out, userId));
        if (!HandshakeAuth.stillCurrent(http, httpSessionId)) out.close(SyncMessages.SESSION_EXPIRED); // ended before we registered
    }

    @Override
    public void afterConnectionClosed(WebSocketSession ws, CloseStatus status) {
        if (ws.getAttributes().get(CONN) instanceof Conn c) c.out.closed();
    }

    private void depart(Outbound out) {
        hub.remove(out);
        diagrams.remove(out);
        presence.remove(out);
    }

    @Override
    protected void handleTextMessage(WebSocketSession ws, TextMessage part) {
        if (!(ws.getAttributes().get(CONN) instanceof Conn c) || c.out.isClosed()) return;
        String payload = part.getPayload();
        if (c.pending.length() + payload.length() > maxMessageChars) {
            c.pending = new StringBuilder();
            c.out.close(CloseStatus.TOO_BIG_TO_PROCESS);
            return;
        }
        if (!part.isLast()) {
            c.pending.append(payload);
            return;
        }
        String text = payload;
        if (!c.pending.isEmpty()) {
            text = c.pending.append(payload).toString();
            c.pending = new StringBuilder();
        }
        handle(c, text);
    }

    private void handle(Conn c, String text) {
        Optional<UserPrincipal> user = directory.find(c.userId).filter(u -> !u.mustChangePassword());
        if (user.isEmpty()) {
            c.out.close(SyncMessages.SESSION_EXPIRED);
            return;
        }
        UserPrincipal u = user.get();
        try {
            ClientMessage m = parse(text);
            if (!c.greeted && !"hello".equals(m.t())) throw invalid("먼저 hello를 보내야 합니다.");
            switch (m.t()) {
                case "hello" -> hello(c, u, m);
                case "sub" -> sub(c, m);
                case "unsub" -> unsub(c, m);
                case "focus" -> focus(c, u, m);
                case "batch" -> batch(c, u, m);
                case "dsub" -> diagrams.subscribe(c.out, diagramId(m));
                case "dunsub" -> diagrams.unsubscribe(c.out, diagramId(m));
                case "drag" -> diagrams.drag(c.out, u, diagramId(m), m.nodes(), Boolean.TRUE.equals(m.end()));
                case "ping" -> c.out.send(messages.pong());
                default -> throw invalid("알 수 없는 메시지입니다: " + m.t());
            }
        } catch (ApiException e) {
            c.out.send(messages.error(null, e.code(), e.getMessage()));
        } catch (RuntimeException e) {
            log.error("WebSocket message of user {} failed", u.id(), e);
            c.out.send(messages.error(null, "INTERNAL", "서버 오류가 났습니다. 잠시 뒤 다시 해 보세요."));
        }
    }

    private ClientMessage parse(String text) {
        ClientMessage m;
        try {
            m = messages.parse(text);
        } catch (RuntimeException e) {
            throw invalid("메시지 형식이 올바르지 않습니다.");
        }
        if (m == null || m.t() == null) throw invalid("메시지 형식이 올바르지 않습니다.");
        return m;
    }

    private void hello(Conn c, UserPrincipal u, ClientMessage m) {
        if (m.build() == null || m.build().isBlank()) throw invalid("build가 필요합니다.");
        boolean reload = !m.build().equals(build) && !DEV_BUILD.equals(m.build()) && !DEV_BUILD.equals(build);
        c.greeted = true;
        c.out.send(messages.hello(build, reload, u.id(), u.displayName(), PresenceTracker.color(u.id())));
    }

    /** Registers and answers nothing: the client loads the list over REST after subscribing. */
    private void sub(Conn c, ClientMessage m) {
        ListKey key = key(m);
        if (!projects.exists(key.projectId())) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "프로젝트를 찾을 수 없습니다.");
        if (hub.subscribe(c.out, key)) presence.refresh(c.out, key);
    }

    private void unsub(Conn c, ClientMessage m) {
        ListKey key = key(m);
        if (hub.unsubscribe(c.out, key)) presence.leave(c.out, key);
    }

    /** Presence is display only: a focus whose item is not an id is dropped quietly, and its field is capped. */
    private void focus(Conn c, UserPrincipal u, ClientMessage m) {
        ListKey key = key(m);
        if (!hub.isSubscribed(c.out, key)) throw invalid("구독하지 않은 목록입니다.");
        JsonNode item = m.item();
        Long itemId = null;
        if (item != null && !item.isNull()) {
            if (!item.isIntegralNumber() || !item.canConvertToLong()) return;
            itemId = item.asLong();
        }
        String field = itemId == null ? null : m.field();
        if (field != null && field.length() > MAX_FOCUS_FIELD_LENGTH) field = field.substring(0, MAX_FOCUS_FIELD_LENGTH);
        presence.focus(c.out, key, u.id(), u.displayName(), itemId, field);
    }

    private void batch(Conn c, UserPrincipal u, ClientMessage m) {
        String op = m.op();
        if (op == null || op.isBlank() || op.length() > MAX_OP_LENGTH) throw invalid("op가 필요합니다.");
        Batch b;
        try {
            if (m.project() == null || m.batch() == null || !m.batch().isObject()) throw new IllegalArgumentException();
            b = messages.batch(m.batch());
        } catch (RuntimeException e) {
            c.out.send(messages.error(op, "INVALID_MESSAGE", "batch 형식이 올바르지 않습니다."));
            return;
        }
        long project = m.project();
        TextMessage answer;
        try {
            answer = dedup.once(u.id(), op, () -> apply(u, project, op, b));
        } catch (NotKept e) {
            answer = e.answer;
        } catch (CompletionException e) { // the same op, running on another socket, was not kept either
            if (!(e.getCause() instanceof NotKept n)) throw e;
            answer = n.answer;
        }
        c.out.send(answer);
    }

    /** An answer {@link OpDedup} must not keep: the op did not run, and sent again it should. */
    private static final class NotKept extends RuntimeException {
        final transient TextMessage answer;

        NotKept(TextMessage answer) {
            super(null, null, false, false);
            this.answer = answer;
        }
    }

    /**
     * The answer to a batch: an ack, or the error that refused it. Either is kept by {@link OpDedup}, except BUSY: the
     * batch did not run, so the same op sent again runs.
     */
    private TextMessage apply(UserPrincipal u, long project, String op, Batch b) {
        try {
            return messages.ack(op, items.apply(u, project, b));
        } catch (ApiException e) {
            if (ItemService.BUSY.equals(e.code())) throw new NotKept(messages.error(op, e.code(), e.getMessage()));
            return messages.error(op, e.code(), e.getMessage());
        } catch (RuntimeException e) {
            log.error("Batch {} of user {} failed", op, u.id(), e);
            return messages.error(op, "INTERNAL", "서버 오류가 났습니다. 잠시 뒤 다시 해 보세요.");
        }
    }

    private static long diagramId(ClientMessage m) {
        if (m.diagram() == null) throw invalid("diagram이 필요합니다.");
        return m.diagram();
    }

    private static ListKey key(ClientMessage m) {
        if (m.project() == null || m.type() == null) throw invalid("project와 type이 필요합니다.");
        if (m.parent() != null && m.type().parent() == null) throw invalid("하위 항목 목록만 parent를 가집니다.");
        return new ListKey(m.project(), m.type(), m.parent());
    }

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_MESSAGE", message);
    }
}
