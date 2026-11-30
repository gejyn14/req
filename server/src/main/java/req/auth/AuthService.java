package req.auth;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import req.common.ApiException;

/** Credential checks with lockout, and password changes. */
@Service
public class AuthService {

    private final UserRepository users;
    private final SignupRepository signups;
    private final UserDirectory directory;
    private final PasswordEncoder encoder;
    private final PasswordPolicy policy;
    private final AuditLog audit;
    private final Clock clock;
    private final int maxFailures;
    private final Duration lockFor;
    private volatile String dummyHash;

    public AuthService(UserRepository users, SignupRepository signups, UserDirectory directory, PasswordEncoder encoder,
            PasswordPolicy policy, AuditLog audit, Clock clock, @Value("${req.security.lockout.max-failures:5}") int maxFailures,
            @Value("${req.security.lockout.minutes:15}") long lockoutMinutes) {
        this.users = users;
        this.signups = signups;
        this.directory = directory;
        this.encoder = encoder;
        this.policy = policy;
        this.audit = audit;
        this.clock = clock;
        this.maxFailures = maxFailures;
        this.lockFor = Duration.ofMinutes(lockoutMinutes);
    }

    /**
     * Verifies the password and returns the user; throws BAD_CREDENTIALS (401), LOCKED (423) or, for a login a 회원 가입
     * request holds, SIGNUP_PENDING (403). Audits every outcome.
     */
    public UserRepository.Row authenticate(String login, String password, String ip) {
        String name = login == null ? "" : login.trim();
        var found = users.findByLogin(name);
        if (found.isEmpty()) {
            // One hash either way, so timing tells nothing; only the requester's own password learns the request waits
            var pending = signups.pendingHash(name);
            if (encoder.matches(password, pending.orElseGet(this::dummyHash)) && pending.isPresent()) {
                audit.record(null, name, "LOGIN_FAIL", Map.of("reason", "pending"), ip);
                throw new ApiException(HttpStatus.FORBIDDEN, "SIGNUP_PENDING", "가입 승인을 기다리고 있습니다.");
            }
            audit.record(null, name, "LOGIN_FAIL", Map.of("reason", "unknown"), ip);
            throw badCredentials();
        }
        UserRepository.Row u = found.get();
        Instant now = clock.instant();
        // Reserve the attempt before the slow password check, so parallel guesses cannot all slip past the lock.
        if (users.reserveAttempt(u.id(), maxFailures, now, now.plus(lockFor)).isEmpty()) {
            Instant until = users.findById(u.id()).map(UserRepository.Row::lockedUntil).orElse(now.plus(lockFor));
            audit.record(u.id(), u.login(), "LOGIN_LOCKED", Map.of(), ip);
            throw new ApiException(HttpStatus.LOCKED, "LOCKED", "로그인 시도가 너무 많아 잠겼습니다. 잠시 뒤 다시 해 보세요.",
                    Map.of("until", String.valueOf(until)));
        }
        if (!u.active() || !encoder.matches(password, u.passwordHash())) {
            audit.record(u.id(), u.login(), "LOGIN_FAIL", Map.of(), ip);
            throw badCredentials();
        }
        users.resetFailures(u.id());
        directory.invalidate(u.id());
        audit.record(u.id(), u.login(), "LOGIN_OK", Map.of(), ip);
        return u;
    }

    public void changePassword(UserPrincipal who, String current, String next, String ip) {
        UserRepository.Row u = users.findById(who.id())
                .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHENTICATED", "로그인이 필요합니다."));
        if (!encoder.matches(current, u.passwordHash())) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "BAD_CREDENTIALS", "현재 비밀번호가 올바르지 않습니다.");
        }
        policy.check(next, u.login());
        if (next.equals(current)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "PASSWORD_POLICY", "새 비밀번호는 현재 비밀번호와 달라야 합니다.");
        }
        users.setPassword(u.id(), encoder.encode(next), false);
        directory.invalidate(u.id());
        audit.record(u.id(), u.login(), "PASSWORD_CHANGE", Map.of(), ip);
    }

    private static ApiException badCredentials() {
        return new ApiException(HttpStatus.UNAUTHORIZED, "BAD_CREDENTIALS", "아이디 또는 비밀번호가 올바르지 않습니다.");
    }

    private String dummyHash() {
        String h = dummyHash;
        if (h == null) dummyHash = h = encoder.encode("dummy-password-for-timing");
        return h;
    }
}
