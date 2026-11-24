package req.auth;

import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.Map;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/** Append-only record of security-relevant actions. */
@Component
public class AuditLog {

    private final JdbcClient jdbc;
    private final JsonMapper json;
    private final Clock clock;

    public AuditLog(JdbcClient jdbc, JsonMapper json, Clock clock) {
        this.jdbc = jdbc;
        this.json = json;
        this.clock = clock;
    }

    public void record(Long userId, String login, String action, Map<String, Object> detail, String ip) {
        jdbc.sql("insert into audit_log (at, user_id, login, action, detail, ip) values (?, ?, ?, ?, ?::jsonb, ?)")
                .param(OffsetDateTime.ofInstant(clock.instant(), java.time.ZoneOffset.UTC))
                .param(userId).param(login).param(action).param(json.writeValueAsString(detail)).param(ip).update();
    }
}
