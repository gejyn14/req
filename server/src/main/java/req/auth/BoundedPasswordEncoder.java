package req.auth;

import java.util.concurrent.Semaphore;
import java.util.function.Supplier;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * Password hashing, at most {@link #limit()} at once; callers beyond it wait parked, in arrival order. A bcrypt hash at
 * strength 12 keeps a core busy for about a quarter second, and a virtual thread keeps its carrier while it computes:
 * with 500 users signing in at once every carrier was hashing, and the requests that held database connections had no
 * carrier to finish on (list loads of signed-in users p95 4.8s, docs/perf/phase1.md). Bounded, the other carriers stay
 * free for them.
 */
public final class BoundedPasswordEncoder implements PasswordEncoder {

    private final PasswordEncoder delegate;
    private final int limit;
    private final Semaphore permits;

    public BoundedPasswordEncoder(PasswordEncoder delegate, int limit) {
        if (limit < 1) throw new IllegalArgumentException("limit must be at least 1: " + limit);
        this.delegate = delegate;
        this.limit = limit;
        this.permits = new Semaphore(limit, true);
    }

    /** Half the cores, at least one: the other half keeps the carriers of everything else. */
    public static int defaultLimit(int cores) {
        return Math.max(1, cores / 2);
    }

    public int limit() {
        return limit;
    }

    @Override
    public String encode(CharSequence rawPassword) {
        return bounded(() -> delegate.encode(rawPassword));
    }

    @Override
    public boolean matches(CharSequence rawPassword, String encodedPassword) {
        return bounded(() -> delegate.matches(rawPassword, encodedPassword));
    }

    @Override
    public boolean upgradeEncoding(String encodedPassword) {
        return delegate.upgradeEncoding(encodedPassword); // no hashing
    }

    private <T> T bounded(Supplier<T> hash) {
        permits.acquireUninterruptibly();
        try {
            return hash.get();
        } finally {
            permits.release();
        }
    }
}
