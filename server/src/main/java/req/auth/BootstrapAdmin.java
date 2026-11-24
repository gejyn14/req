package req.auth;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

/**
 * On an empty database, creates the first administrator. The bundle's config ships the password as
 * {@value #PLACEHOLDER}; starting with it would give everyone the first login, so that start fails instead.
 */
@Component
@Order(1)
public class BootstrapAdmin implements ApplicationRunner {

    static final String PLACEHOLDER = "CHANGE_ME";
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
        if (PLACEHOLDER.equals(configuredPassword)) {
            throw new IllegalStateException("req.bootstrap.admin-password is still the placeholder " + PLACEHOLDER
                    + ": set the first administrator's password in config/application.yml before the first start.");
        }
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
