package req.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;

/** The bundle's config ships {@code req.bootstrap.admin-password: CHANGE_ME}; a first start with it must not happen. */
class BootstrapAdminTest {

    /** A user table that is empty or not, recording whether a user was added. */
    static final class FakeUsers extends UserRepository {
        private final boolean empty;
        String insertedLogin;

        FakeUsers(boolean empty) {
            super(null);
            this.empty = empty;
        }

        @Override
        public boolean noUsers() {
            return empty;
        }

        @Override
        public long insert(String login, String displayName, String department, String passwordHash, Role role,
                boolean mustChange) {
            insertedLogin = login;
            return 1;
        }
    }

    private static final BCryptPasswordEncoder ENCODER = new BCryptPasswordEncoder(4);

    @Test
    void refusesThePlaceholderOnAnEmptyDatabase() {
        FakeUsers users = new FakeUsers(true);
        assertThatThrownBy(() -> new BootstrapAdmin(users, ENCODER, "CHANGE_ME").run(null))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("req.bootstrap.admin-password")
                .hasMessageContaining("CHANGE_ME");
        assertThat(users.insertedLogin).isNull();
    }

    @Test
    void placeholderDoesNotMatterOnceThereAreUsers() {
        FakeUsers users = new FakeUsers(false);
        new BootstrapAdmin(users, ENCODER, "CHANGE_ME").run(null);
        assertThat(users.insertedLogin).isNull();
    }

    @Test
    void aRealPasswordCreatesTheAdmin() {
        FakeUsers users = new FakeUsers(true);
        new BootstrapAdmin(users, ENCODER, "Adm1n!install").run(null);
        assertThat(users.insertedLogin).isEqualTo("admin");
    }
}
