package req.usage;

import java.time.Clock;
import java.time.LocalDate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;
import req.auth.Capability;
import req.auth.UserPrincipal;
import req.template.TemplateService;

/** 사용 현황 ({@link Capability#USAGE}), computed on each request. */
@RestController
public class UsageController {

    static final int DAYS = 30;

    private final UsageRepository repo;
    private final TemplateService templates;
    private final Clock clock;

    UsageController(UsageRepository repo, TemplateService templates, Clock clock) {
        this.repo = repo;
        this.templates = templates;
        this.clock = clock;
    }

    @GetMapping("/api/admin/projects/{p}/usage")
    UsageView usage(UserPrincipal me, @PathVariable long p) {
        me.require(Capability.USAGE);
        LocalDate to = LocalDate.ofInstant(clock.instant(), ActiveDays.SEOUL);
        return repo.load(p, to.minusDays(DAYS - 1), to, templates.required(p));
    }
}
