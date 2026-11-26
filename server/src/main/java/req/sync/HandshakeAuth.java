package req.sync;

import jakarta.servlet.http.HttpSession;
import java.util.Map;
import java.util.Optional;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.http.server.ServletServerHttpRequest;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.server.HandshakeInterceptor;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;

/**
 * The only guard on /ws and /ws/doc/* (Spring Security lets them through): the upgrade needs a signed-in HTTP session whose user is
 * active and has no pending password change; 401 or 403 otherwise. Spring's same-origin check runs after this one.
 * The user id and the HTTP session (and its id) go into the socket's attributes.
 */
@Component
public class HandshakeAuth implements HandshakeInterceptor {

    public static final String USER_ID = HandshakeAuth.class.getName() + ".userId";
    public static final String HTTP_SESSION_ID = HandshakeAuth.class.getName() + ".httpSessionId";
    public static final String HTTP_SESSION = HandshakeAuth.class.getName() + ".httpSession";

    private final UserDirectory directory;

    public HandshakeAuth(UserDirectory directory) {
        this.directory = directory;
    }

    @Override
    public boolean beforeHandshake(ServerHttpRequest request, ServerHttpResponse response, WebSocketHandler handler,
            Map<String, Object> attributes) {
        HttpSession session = request instanceof ServletServerHttpRequest r ? r.getServletRequest().getSession(false) : null;
        Optional<UserPrincipal> user = Optional.ofNullable(session).flatMap(HandshakeAuth::userId).flatMap(directory::find);
        if (user.isEmpty()) {
            response.setStatusCode(HttpStatus.UNAUTHORIZED);
            return false;
        }
        if (user.get().mustChangePassword()) {
            response.setStatusCode(HttpStatus.FORBIDDEN);
            return false;
        }
        attributes.put(USER_ID, user.get().id());
        attributes.put(HTTP_SESSION_ID, session.getId());
        attributes.put(HTTP_SESSION, session);
        return true;
    }

    @Override
    public void afterHandshake(ServerHttpRequest request, ServerHttpResponse response, WebSocketHandler handler, Exception e) {}

    /** False once the HTTP session has been invalidated or has changed id since the handshake. */
    public static boolean stillCurrent(HttpSession session, String handshakeId) {
        try {
            session.getLastAccessedTime();
            return session.getId().equals(handshakeId);
        } catch (IllegalStateException invalidated) {
            return false;
        }
    }

    private static Optional<Long> userId(HttpSession session) {
        Object ctx;
        try {
            ctx = session.getAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY);
        } catch (IllegalStateException invalidated) {
            return Optional.empty();
        }
        Authentication auth = ctx instanceof SecurityContext sc ? sc.getAuthentication() : null;
        if (auth == null || !auth.isAuthenticated()) return Optional.empty();
        try {
            return Optional.of(Long.parseLong(auth.getName()));
        } catch (NumberFormatException e) {
            return Optional.empty();
        }
    }
}
