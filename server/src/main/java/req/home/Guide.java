package req.home;

import java.time.Clock;
import java.time.ZoneOffset;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import req.auth.UserPrincipal;

/** The first-login guide on the home: it shows until the user closes it, and comes back when they ask for it in 도움말. */
@Service
public class Guide {

    private final JdbcClient jdbc;
    private final Clock clock;

    public Guide(JdbcClient jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    boolean shows(long userId) {
        return jdbc.sql("select guide_closed_at is null from app_user where id = ?").param(userId).query(Boolean.class).single();
    }

    /** Closed (true) or shown again; doing it twice changes nothing. */
    @Transactional
    public void close(UserPrincipal u, boolean closed) {
        jdbc.sql("update app_user set guide_closed_at = case when ? then coalesce(guide_closed_at, ?) end where id = ?")
                .param(closed).param(clock.instant().atOffset(ZoneOffset.UTC)).param(u.id()).update();
    }
}
