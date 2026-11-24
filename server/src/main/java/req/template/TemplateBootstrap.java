package req.template;

import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

/** Gives projects that predate templates (or lost one) their default templates at startup. */
@Component
@Order(2)
public class TemplateBootstrap implements ApplicationRunner {

    private final TemplateRepository repo;
    private final TemplateService service;

    public TemplateBootstrap(TemplateRepository repo, TemplateService service) {
        this.repo = repo;
        this.service = service;
    }

    @Override
    public void run(ApplicationArguments args) {
        repo.projectsWithoutAllTemplates().forEach(service::seedDefaults);
    }
}
