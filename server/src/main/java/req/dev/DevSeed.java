package req.dev;

import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Profile;
import org.springframework.core.annotation.Order;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import req.auth.Role;
import req.auth.UserRepository;
import req.project.ProjectRepository;
import req.project.ProjectService;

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
    private final ProjectRepository projects;
    private final ProjectService projectService;

    public DevSeed(UserRepository users, PasswordEncoder encoder, ProjectRepository projects,
            ProjectService projectService) {
        this.users = users;
        this.encoder = encoder;
        this.projects = projects;
        this.projectService = projectService;
    }

    @Override
    public void run(ApplicationArguments args) {
        users.setMustChange("admin", false);
        seedUser("ba1", "김민준", "증거금운영팀", Role.BA);
        seedUser("ba2", "이서연", "회계운영팀", Role.BA);
        seedUser("dev1", "박개발", "증거금개발팀", Role.DEV);
        seedUser("biz1", "최현업", "증거금운영팀", Role.BUSINESS);
        seedUser("viewer1", "정조회", "품질관리팀", Role.VIEWER);
        seedUser("pm1", "한피엠", "PM팀", Role.PM);
        seedProject();
    }

    private void seedProject() {
        long project = projects.projects().getFirst().id();
        seedBiz(project, "AC", "회계");
        seedBiz(project, "FM", "자금");
        seedBiz(project, "MG", "증거금");
        if (projects.systems(project).stream().noneMatch(s -> s.name().equals("WINGS+"))) {
            projectService.createSystem(project, "WINGS+");
        }
        assign("ba1", project, "MG");
        assign("ba2", project, "AC");
        assign("dev1", project, "MG");
    }

    private void seedBiz(long project, String code, String name) {
        if (projects.biz(project).stream().noneMatch(b -> b.code().equals(code))) {
            projectService.createBiz(project, code, name);
        }
    }

    /** Adds the 업무 to the user's assignments, keeping the ones already there. */
    private void assign(String login, long project, String bizCode) {
        long userId = users.findByLogin(login).orElseThrow().id();
        long bizId = projects.biz(project).stream().filter(b -> b.code().equals(bizCode)).findFirst().orElseThrow().id();
        var ids = new java.util.HashSet<>(users.bizIds(userId));
        if (ids.add(bizId)) projectService.assignBiz(userId, ids);
    }

    private void seedUser(String login, String name, String department, Role role) {
        if (users.findByLogin(login).isEmpty()) {
            users.insert(login, name, department, encoder.encode(PASSWORD), role, false);
        }
    }
}
