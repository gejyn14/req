package req.auth;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

/** On an empty database, creates the first administrator. */
@Component
@Order(1)
public class BootstrapAdmin implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(BootstrapAdmin.class);

    private final UserRepository users;
    private final PasswordEncoder encoder;
    private final String configuredPassword;

    public BootstrapAdmin(UserRepository users, PasswordEncoder encoder,
            @Value("${req.bootstrap.admin-password:}") String configuredPassword) {
        this.users = users;
        this.encoder = encoder;
        this.configuredPassword = configuredPassword;
    }

    @Override
    public void run(ApplicationArguments args) {
        if (!users.noUsers()) return;
        boolean random = configuredPassword == null || configuredPassword.isBlank();
        String password = random ? TempPasswords.generate(16) : configuredPassword;
        users.insert("admin", "관리자", "", encoder.encode(password), Role.ADMIN, true);
        if (random) {
            log.warn("Created the first administrator 'admin' with the one-time password {} (change it at first login)", password);
        } else {
            log.info("Created the first administrator 'admin' with the configured password");
        }
    }
}
