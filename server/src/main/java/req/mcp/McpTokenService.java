package req.mcp;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import req.auth.AuditLog;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.common.ApiException;

/**
 * A person's own tokens for AI 연결 (MCP). A token is {@code req_} and 40 random URL-safe characters; only its SHA-256 is
 * stored, and it is shown once, when made. It acts as its user ({@link UserDirectory}, so a deactivated user's tokens
 * stop at once) until it is revoked. {@code last_used_at} is written at most every {@link #TOUCH_EVERY}.
 */
@Service
public class McpTokenService {

    public static final String PREFIX = "req_";
    /** Live tokens one person may hold. */
    static final int MAX_LIVE = 10;
    static final int MAX_NAME = 40;
    static final Duration TOUCH_EVERY = Duration.ofMinutes(5);
    /** Characters of the token the list shows: {@code req_} and eight more. */
    static final int SHOWN = PREFIX.length() + 8;

    public record TokenView(long id, String name, String prefix, Instant createdAt, Instant lastUsedAt) {}

    /** A token just made: {@code token} is the only time it is seen. */
    public record Made(TokenView view, String token) {}

    private static final SecureRandom RANDOM = new SecureRandom();

    private final JdbcClient jdbc;
    private final UserDirectory directory;
    private final AuditLog audit;
    private final McpSettings settings;
    private final Clock clock;
    private final Map<Long, Instant> touched = new ConcurrentHashMap<>();

    McpTokenService(JdbcClient jdbc, UserDirectory directory, AuditLog audit, McpSettings settings, Clock clock) {
        this.jdbc = jdbc;
        this.directory = directory;
        this.audit = audit;
        this.settings = settings;
        this.clock = clock;
    }

    /** The user's live tokens, newest first. */
    public List<TokenView> list(UserPrincipal u) {
        return jdbc.sql("select id, name, prefix, created_at, last_used_at from mcp_token where user_id = ? and revoked_at is null order by id desc")
                .param(u.id()).query(McpTokenService::view).list();
    }

    public Made create(UserPrincipal u, String rawName, String ip) {
        if (!settings.enabled()) throw new ApiException(HttpStatus.FORBIDDEN, "MCP_OFF", McpSettings.OFF);
        String name = rawName == null ? "" : rawName.strip();
        if (name.isEmpty()) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "토큰 이름을 적어 주세요. 예: 내 노트북 Claude Code");
        if (name.length() > MAX_NAME) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "토큰 이름은 " + MAX_NAME + "자까지 씁니다.");
        int live = jdbc.sql("select count(*) from mcp_token where user_id = ? and revoked_at is null").param(u.id()).query(Integer.class).single();
        if (live >= MAX_LIVE) {
            throw new ApiException(HttpStatus.CONFLICT, "TOO_MANY_TOKENS", "토큰은 " + MAX_LIVE + "개까지 둘 수 있습니다. 쓰지 않는 토큰을 먼저 폐기하세요.");
        }
        byte[] bytes = new byte[30];
        RANDOM.nextBytes(bytes);
        String token = PREFIX + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        Instant now = clock.instant();
        long id = jdbc.sql("insert into mcp_token (user_id, name, token_hash, prefix, created_at) values (?, ?, ?, ?, ?) returning id")
                .param(u.id()).param(name).param(hash(token)).param(token.substring(0, SHOWN)).param(Timestamp.from(now))
                .query(Long.class).single();
        audit.record(u.id(), u.login(), "MCP_TOKEN_CREATED", Map.of("tokenId", id, "name", name), ip);
        return new Made(new TokenView(id, name, token.substring(0, SHOWN), now, null), token);
    }

    /** Only the user's own token; 404 when there is none (or it is revoked already). */
    public void revoke(UserPrincipal u, long id, String ip) {
        int n = jdbc.sql("update mcp_token set revoked_at = ? where id = ? and user_id = ? and revoked_at is null")
                .param(Timestamp.from(clock.instant())).param(id).param(u.id()).update();
        if (n == 0) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "토큰을 찾을 수 없습니다. 새로 고쳐 보세요.");
        touched.remove(id);
        audit.record(u.id(), u.login(), "MCP_TOKEN_REVOKED", Map.of("tokenId", id), ip);
    }

    /** The user a live token acts as: empty for an unknown or revoked token, or one whose user is deactivated. */
    public Optional<UserPrincipal> authenticate(String token) {
        if (token == null || !token.startsWith(PREFIX) || token.length() > 200) return Optional.empty();
        record Live(long id, long userId) {}
        Optional<Live> live = jdbc.sql("select id, user_id from mcp_token where token_hash = ? and revoked_at is null").param(hash(token))
                .query((rs, n) -> new Live(rs.getLong(1), rs.getLong(2))).optional();
        if (live.isEmpty()) return Optional.empty();
        Optional<UserPrincipal> user = directory.find(live.get().userId());
        user.ifPresent(p -> touch(live.get().id()));
        return user;
    }

    private void touch(long tokenId) {
        Instant now = clock.instant();
        Instant last = touched.get(tokenId);
        if (last != null && last.plus(TOUCH_EVERY).isAfter(now)) return;
        touched.put(tokenId, now);
        jdbc.sql("update mcp_token set last_used_at = ? where id = ? and (last_used_at is null or last_used_at < ?)")
                .param(Timestamp.from(now)).param(tokenId).param(Timestamp.from(now.minus(TOUCH_EVERY))).update();
    }

    static String hash(String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static TokenView view(ResultSet rs, int n) throws SQLException {
        Timestamp used = rs.getTimestamp("last_used_at");
        return new TokenView(rs.getLong("id"), rs.getString("name"), rs.getString("prefix"), rs.getTimestamp("created_at").toInstant(),
                used == null ? null : used.toInstant());
    }
}
