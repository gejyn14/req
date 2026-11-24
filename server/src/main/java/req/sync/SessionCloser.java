package req.sync;

import jakarta.servlet.http.HttpSessionEvent;
import jakarta.servlet.http.HttpSessionIdListener;
import jakarta.servlet.http.HttpSessionListener;
import org.springframework.stereotype.Component;

/**
 * A socket lives only as long as the HTTP session it was opened under: when that session times out, is logged out, or
 * changes id at a new login, its sockets close with 4401. Socket traffic never refreshes the HTTP session.
 *
 * <p>The close happens on the listener thread. Tomcat closes sockets of a signed-in upgrade with 1008 when it unbinds
 * the session's attributes, which comes right after the {@code sessionDestroyed} listeners; 4401 has to be sent first.
 */
@Component
public class SessionCloser implements HttpSessionListener, HttpSessionIdListener {

    private final ListHub hub;

    public SessionCloser(ListHub hub) {
        this.hub = hub;
    }

    @Override
    public void sessionDestroyed(HttpSessionEvent e) {
        hub.closeHttpSession(e.getSession().getId(), SyncMessages.SESSION_EXPIRED);
    }

    @Override
    public void sessionIdChanged(HttpSessionEvent e, String oldSessionId) {
        hub.closeHttpSession(oldSessionId, SyncMessages.SESSION_EXPIRED);
    }
}
