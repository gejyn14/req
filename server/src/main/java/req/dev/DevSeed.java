package req.dev;

import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Profile;
import org.springframework.core.annotation.Order;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import req.auth.Role;
import req.auth.UserRepository;

/**
 * Sample data for the dev and e2e profiles; safe to run on every start. Users have the password
 * {@code req.bootstrap.admin-password} (Passw0rd!e2e) and need no password change.
 */
@Component
@Profile({"dev", "e2e"})
@Order(2)
public class DevSeed implements ApplicationRunner {

    static final String PASSWORD = "Passw0rd!e2e";

    private final UserRepository users;
    private final PasswordEncoder encoder;

    public DevSeed(UserRepository users, PasswordEncoder encoder) {
        this.users = users;
        this.encoder = encoder;
    }

    @Override
    public void run(ApplicationArguments args) {
        users.setMustChange("admin", false);
        seedUser("ba1", "김민준", "증거금운영팀", Role.BA);
        seedUser("ba2", "이서연", "회계운영팀", Role.BA);
        seedUser("dev1", "박개발", "증거금개발팀", Role.DEV);
        seedUser("biz1", "최현업", "증거금운영팀", Role.BUSINESS);
        seedUser("viewer1", "정조회", "품질관리팀", Role.VIEWER);
    }

    private void seedUser(String login, String name, String department, Role role) {
        if (users.findByLogin(login).isEmpty()) {
            users.insert(login, name, department, encoder.encode(PASSWORD), role, false);
        }
    }
}
