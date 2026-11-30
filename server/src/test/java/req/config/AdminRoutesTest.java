package req.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;
import req.auth.Role;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;

/**
 * Every handler under /api/admin, with what a PM gets there (F46), and the few a BA reaches. A new handler fails this test
 * until it is listed with the PM's answer. Each probe is a request the handler refuses or answers without a lasting change
 * to shared data: an unknown id, a blank name, or this test's own project.
 */
class AdminRoutesTest extends IntegrationTest {

    @Autowired @Qualifier("requestMappingHandlerMapping") RequestMappingHandlerMapping mapping;
    @Autowired ProjectService projects;

    /** {@code pm}: a PM is let through (any answer but 403). */
    private record Probe(String method, String pattern, String url, Object body, boolean pm) {}

    /** What a BA reaches: listing and making 업무 (ADD_BIZ). Renaming or moving 업무 0 is refused, as it is no 업무 of theirs. */
    private static final Set<String> BA_REACHES = Set.of("GET /api/admin/projects/{p}/biz", "POST /api/admin/projects/{p}/biz",
            "POST /api/admin/projects/{p}/biz/tree");

    private long p;

    @BeforeEach
    void project() {
        p = projects.createProject("R" + UUID.randomUUID().toString().substring(0, 8), "관리 경로", null);
    }

    private List<Probe> probes() {
        String t = "/api/admin/projects/" + p + "/templates/SCREEN";
        String tp = "/api/admin/projects/{p}/templates/{type}";
        String c = "/api/admin/projects/" + p + "/template-copies";
        String cp = "/api/admin/projects/{p}/template-copies";
        return List.of(
                new Probe("GET", "/api/admin/users", "/api/admin/users", null, true),
                new Probe("POST", "/api/admin/users", "/api/admin/users", Map.of("login", " ", "role", "BA"), true),
                new Probe("PATCH", "/api/admin/users/{id}", "/api/admin/users/0", Map.of("role", "BA"), true),
                new Probe("POST", "/api/admin/users/{id}/reset-password", "/api/admin/users/0/reset-password", Map.of(), true),
                new Probe("POST", "/api/admin/users/import", "/api/admin/users/import", "not a workbook", true),
                new Probe("PUT", "/api/admin/users/{id}/biz", "/api/admin/users/0/biz", Map.of("bizIds", List.of()), true),
                new Probe("GET", "/api/admin/signups", "/api/admin/signups", null, true),
                new Probe("POST", "/api/admin/signups/{id}/approve", "/api/admin/signups/0/approve", Map.of("role", "BA"), true),
                new Probe("POST", "/api/admin/signups/{id}/reject", "/api/admin/signups/0/reject", Map.of(), true),
                new Probe("POST", "/api/admin/projects", "/api/admin/projects", Map.of("code", " ", "name", " "), false),
                new Probe("GET", "/api/admin/projects/{p}/biz", "/api/admin/projects/" + p + "/biz", null, true),
                new Probe("POST", "/api/admin/projects/{p}/biz", "/api/admin/projects/" + p + "/biz", Map.of("code", " ", "name", " "), true),
                new Probe("PATCH", "/api/admin/projects/{p}/biz/{id}", "/api/admin/projects/" + p + "/biz/0", Map.of("name", "x"), true),
                new Probe("POST", "/api/admin/projects/{p}/biz/tree", "/api/admin/projects/" + p + "/biz/tree", Map.of("nodes", List.of()), true),
                new Probe("POST", "/api/admin/projects/{p}/biz/{id}/move", "/api/admin/projects/" + p + "/biz/0/move", Map.of(), true),
                new Probe("GET", "/api/admin/projects/{p}/systems", "/api/admin/projects/" + p + "/systems", null, true),
                new Probe("POST", "/api/admin/projects/{p}/systems", "/api/admin/projects/" + p + "/systems", Map.of("name", " "), false),
                new Probe("PATCH", "/api/admin/projects/{p}/systems/{id}", "/api/admin/projects/" + p + "/systems/0", Map.of("name", "x"), false),
                new Probe("PUT", "/api/admin/projects/{p}/hidden-types", "/api/admin/projects/" + p + "/hidden-types",
                        Map.of("types", java.util.List.of("NO_SUCH_TYPE")), false),
                new Probe("PUT", "/api/admin/projects/{p}/print-template", "/api/admin/projects/" + p + "/print-template",
                        Map.of("titleFormat", " "), false),
                new Probe("POST", "/api/admin/projects/{p}/print-template/logo", "/api/admin/projects/" + p + "/print-template/logo",
                        "not a picture", false),
                new Probe("PUT", "/api/admin/projects/{p}/remind-days", "/api/admin/projects/" + p + "/remind-days", Map.of("days", 999), false),
                new Probe("GET", "/api/admin/projects/{p}/user-biz", "/api/admin/projects/" + p + "/user-biz", null, true),
                new Probe("GET", "/api/admin/projects/{p}/usage", "/api/admin/projects/" + p + "/usage", null, true),
                new Probe("GET", "/api/admin/usage/page-views", "/api/admin/usage/page-views?from=2026-01-02&to=2026-01-01", null, true),
                new Probe("GET", "/api/admin/feedback", "/api/admin/feedback", null, false),
                new Probe("POST", "/api/admin/feedback/{id}/done", "/api/admin/feedback/0/done", Map.of(), false),
                new Probe("GET", "/api/admin/ops-status", "/api/admin/ops-status", null, false),
                new Probe("GET", tp + "/overrides", t + "/overrides?biz=0", null, true),
                new Probe("PUT", tp + "/hidden", t + "/hidden", Map.of("bizId", 0, "keys", List.of()), true),
                // a project-wide field: the project's setting (a 업무's own field is the PM's: PmRoleTest)
                new Probe("POST", tp + "/fields", t + "/fields", Map.of("label", " ", "type", "TEXT", "required", false), false),
                new Probe("PATCH", tp + "/fields/{key}", t + "/fields/screen_type", Map.of("label", " ", "required", false), false),
                new Probe("POST", tp + "/fields/{key}/type", t + "/fields/screen_type/type", Map.of("fieldType", "SELECT"), false),
                new Probe("DELETE", tp + "/fields/{key}", t + "/fields/menu_path", Map.of(), false),
                new Probe("PUT", tp + "/statuses", t + "/statuses", Map.of("statuses", List.of("작성", "완료")), false),
                new Probe("PUT", tp + "/order", t + "/order", Map.of("keys", List.of()), false),
                new Probe("GET", cp + "/preview", c + "/preview?from=0&to=1", null, true),
                new Probe("POST", cp, c, Map.of("from", 0, "to", 1), true),
                new Probe("GET", cp, c + "?biz=0", null, true),
                new Probe("GET", cp + "/{id}/undo", c + "/0/undo", null, true),
                new Probe("POST", cp + "/{id}/undo", c + "/0/undo", Map.of(), true));
    }

    @Test
    void everyAdminHandlerIsListedWithThePmsAnswer() {
        var routes = new TreeSet<String>();
        mapping.getHandlerMethods().keySet().forEach(info -> info.getPatternValues().stream().filter(x -> x.startsWith("/api/admin"))
                .forEach(x -> info.getMethodsCondition().getMethods().forEach(m -> routes.add(m.name() + " " + x))));
        var listed = new TreeSet<String>();
        probes().forEach(pr -> listed.add(pr.method() + " " + pr.pattern()));
        assertThat(listed).as("each /api/admin handler has a probe and the PM's answer").isEqualTo(routes);
    }

    @Test
    void aPmReachesTeamRegistrationAndUsageOnly_aBaThe업무Only() {
        TestSession pm = user(Role.PM);
        TestSession admin = admin();
        TestSession ba = user(Role.BA);
        for (Probe pr : probes()) {
            int got = call(pm, pr).status();
            if (pr.pm()) assertThat(got).as("PM reaches %s %s", pr.method(), pr.pattern()).isNotEqualTo(403);
            else assertThat(got).as("PM is refused %s %s", pr.method(), pr.pattern()).isEqualTo(403);
            int baGot = call(ba, pr).status();
            if (BA_REACHES.contains(pr.method() + " " + pr.pattern())) assertThat(baGot).as("BA reaches %s %s", pr.method(), pr.pattern()).isNotEqualTo(403);
            else assertThat(baGot).as("BA is refused %s %s", pr.method(), pr.pattern()).isEqualTo(403);
            // last: the 관리자's probe of a project-wide field changes it in this test's project
            assertThat(call(admin, pr).status()).as("관리자 reaches %s %s", pr.method(), pr.pattern()).isNotEqualTo(403);
        }
    }

    private static TestResponse call(TestSession s, Probe pr) {
        return switch (pr.method()) {
            case "GET" -> s.get(pr.url());
            case "POST" -> pr.body() instanceof String text
                    ? s.upload(pr.url(), "file", "users.xlsx", text.getBytes(java.nio.charset.StandardCharsets.UTF_8))
                    : s.post(pr.url(), pr.body());
            case "PUT" -> s.put(pr.url(), pr.body());
            case "PATCH" -> s.patch(pr.url(), pr.body());
            case "DELETE" -> s.delete(pr.url(), pr.body());
            default -> throw new IllegalArgumentException(pr.method());
        };
    }
}
