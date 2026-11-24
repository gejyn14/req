package req.sync;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;

/**
 * Raw WebSocket at /ws. Allowed origins stay at Spring's default, same origin only: the session cookie rides along on
 * every upgrade, so the Origin check is what keeps other sites from opening a socket as the user.
 */
@Configuration(proxyBeanMethods = false)
@EnableWebSocket
public class SyncConfig implements WebSocketConfigurer {

    private final SyncHandler handler;
    private final HandshakeAuth auth;

    public SyncConfig(SyncHandler handler, HandshakeAuth auth) {
        this.handler = handler;
        this.auth = auth;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(handler, "/ws").addInterceptors(auth);
    }
}
