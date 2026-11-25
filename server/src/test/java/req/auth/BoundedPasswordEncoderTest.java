package req.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.security.crypto.password.PasswordEncoder;
import req.config.SecurityConfig;

/**
 * At most the limit of password hashes run at once, so a crowd of sign-ins leaves the other carriers of the virtual
 * threads to the requests that hold database connections (500 sign-ins at once: list loads of signed-in users p95
 * 4.8s with every carrier in bcrypt).
 */
class BoundedPasswordEncoderTest {

    /** A hash that takes 30 ms and counts how many run at once. */
    private static final class SlowEncoder implements PasswordEncoder {
        final AtomicInteger running = new AtomicInteger();
        final AtomicInteger most = new AtomicInteger();

        private void work() {
            most.accumulateAndGet(running.incrementAndGet(), Math::max);
            try {
                Thread.sleep(30);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                running.decrementAndGet();
            }
        }

        @Override
        public String encode(CharSequence raw) {
            work();
            return "h:" + raw;
        }

        @Override
        public boolean matches(CharSequence raw, String encoded) {
            work();
            return encoded.equals("h:" + raw);
        }
    }

    @Test
    void noMoreHashesRunAtOnceThanTheLimitAndEveryCallerGetsItsAnswer() throws Exception {
        SlowEncoder slow = new SlowEncoder();
        PasswordEncoder bounded = new BoundedPasswordEncoder(slow, 3);
        List<Future<Boolean>> calls = new ArrayList<>();
        try (var threads = Executors.newVirtualThreadPerTaskExecutor()) {
            for (int i = 0; i < 30; i++) {
                int n = i;
                calls.add(threads.submit(() -> n % 2 == 0 ? bounded.matches("pw" + n, "h:pw" + n) : bounded.encode("pw" + n).equals("h:pw" + n)));
            }
            for (Future<Boolean> c : calls) assertThat(c.get()).isTrue();
        }
        assertThat(slow.most.get()).isEqualTo(3);
    }

    @Test
    void theApplicationBoundsHashingToHalfTheCoresUnlessConfigured() {
        int cores = Runtime.getRuntime().availableProcessors();
        assertThat(BoundedPasswordEncoder.defaultLimit(10)).isEqualTo(5);
        assertThat(BoundedPasswordEncoder.defaultLimit(1)).isEqualTo(1);
        assertThat(((BoundedPasswordEncoder) SecurityConfig.passwordEncoder(0)).limit()).isEqualTo(BoundedPasswordEncoder.defaultLimit(cores));
        assertThat(((BoundedPasswordEncoder) SecurityConfig.passwordEncoder(2)).limit()).isEqualTo(2);
    }
}
