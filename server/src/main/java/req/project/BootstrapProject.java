package req.project;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

/** On a database without projects, creates the first one from configuration. */
@Component
@Order(1)
public class BootstrapProject implements ApplicationRunner {

    private final ProjectRepository repo;
    private final ProjectService service;
    private final String code;
    private final String name;

    public BootstrapProject(ProjectRepository repo, ProjectService service, @Value("${req.bootstrap.project.code:SWJ}") String code,
            @Value("${req.bootstrap.project.name:신원장}") String name) {
        this.repo = repo;
        this.service = service;
        this.code = code;
        this.name = name;
    }

    @Override
    public void run(ApplicationArguments args) {
        if (repo.noProjects()) service.createProject(code, name, null);
    }
}
