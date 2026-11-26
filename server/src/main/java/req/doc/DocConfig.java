package req.doc;

import jakarta.servlet.http.HttpSessionEvent;
import jakarta.servlet.http.HttpSessionIdListener;
import jakarta.servlet.http.HttpSessionListener;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import req.sync.HandshakeAuth;
import req.sync.SyncMessages;

/**
 * The document sockets at /ws/doc/{itemId}, guarded like /ws (same origin, a signed-in session), and closed with 4401
 * with the HTTP session they were opened under.
 */
@Configuration(proxyBeanMethods = false)
public class DocConfig implements WebSocketConfigurer {

    private final DocSocket socket;
    private final HandshakeAuth auth;

    public DocConfig(DocSocket socket, HandshakeAuth auth) {
        this.socket = socket;
        this.auth = auth;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(socket, DocSocket.PATH + "*").addInterceptors(auth);
    }

    @Bean
    DocSessionCloser docSessionCloser(DocRooms rooms) {
        return new DocSessionCloser(rooms);
    }

    /** See req.sync.SessionCloser: 4401 has to go out before Tomcat closes a signed-in upgrade with 1008. */
    static final class DocSessionCloser implements HttpSessionListener, HttpSessionIdListener {

        private final DocRooms rooms;

        DocSessionCloser(DocRooms rooms) {
            this.rooms = rooms;
        }

        @Override
        public void sessionDestroyed(HttpSessionEvent e) {
            rooms.closeHttpSession(e.getSession().getId(), SyncMessages.SESSION_EXPIRED);
        }

        @Override
        public void sessionIdChanged(HttpSessionEvent e, String oldSessionId) {
            rooms.closeHttpSession(oldSessionId, SyncMessages.SESSION_EXPIRED);
        }
    }
}
