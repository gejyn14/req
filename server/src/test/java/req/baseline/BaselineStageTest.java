package req.baseline;

import static org.assertj.core.api.Assertions.assertThat;

import com.zaxxer.hikari.HikariDataSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import req.auth.Role;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/** 단계: each 기준선 stands for one of a short list ADMIN keeps, 현행 확정, 설계 확정 and 개발 착수 to start with. */
class BaselineStageTest extends IntegrationTest {

    @Autowired ProjectService projects;
    @Autowired DataSource dataSource;

    private TestSession adminApi;
    private long p;

    @BeforeEach
    void project() {
        adminApi = admin();
        p = projects.createProject("S" + UUID.randomUUID().toString().substring(0, 8), "단계", null);
    }

    private JsonNode stages() {
        TestResponse r = adminApi.get("/api/projects/" + p + "/baseline-stages");
        assertThat(r.status()).isEqualTo(200);
        return r.json();
    }

    private static List<String> names(JsonNode stages) {
        List<String> out = new ArrayList<>();
        stages.forEach(s -> out.add(s.path("name").asString()));
        return out;
    }

    private long stageId(String name) {
        for (JsonNode s : stages()) if (s.path("name").asString().equals(name)) return s.path("id").asLong();
        throw new AssertionError("no 단계 " + name);
    }

    private JsonNode take(String name, Long stageId) {
        TestResponse r = adminApi.post("/api/projects/" + p + "/baselines", stageId == null ? Map.of("name", name) : Map.of("name", name, "stageId", stageId));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    @Test
    void aNewProjectHasTheThreeDefaultsAndABaselineTakenWithoutOneIsTheFirst() {
        assertThat(names(stages())).containsExactly("현행 확정", "설계 확정", "개발 착수");

        JsonNode first = take("착수 전", null);
        assertThat(first.path("stage").path("name").asString()).isEqualTo("현행 확정");
        JsonNode design = take("설계 끝", stageId("설계 확정"));
        assertThat(design.path("stage").path("name").asString()).isEqualTo("설계 확정");

        JsonNode list = adminApi.get("/api/projects/" + p + "/baselines").json();
        assertThat(list.get(0).path("name").asString()).isEqualTo("설계 끝");
        assertThat(list.get(0).path("stage").path("id").asLong()).isEqualTo(stageId("설계 확정"));
        assertThat(stages().get(0).path("baselines").asInt()).isEqualTo(1);

        long other = projects.createProject("S" + UUID.randomUUID().toString().substring(0, 8), "다른 프로젝트", null);
        long foreign = adminApi.get("/api/projects/" + other + "/baseline-stages").json().get(0).path("id").asLong();
        TestResponse wrong = adminApi.post("/api/projects/" + p + "/baselines", Map.of("name", "남의 단계", "stageId", foreign));
        assertThat(wrong.status()).isEqualTo(400);
        assertThat(wrong.json().path("code").asString()).isEqualTo("INVALID_STAGE");
    }

    @Test
    void adminAddsRenamesAndDeletesAStageNoBaselineStandsForAndNoOneElseMay() {
        TestSession ba = user(Role.BA, "MG");
        assertThat(ba.post("/api/projects/" + p + "/baseline-stages", Map.of("name", "통합 테스트")).status()).isEqualTo(403);
        assertThat(ba.get("/api/projects/" + p + "/baseline-stages").status()).isEqualTo(200);

        TestResponse added = adminApi.post("/api/projects/" + p + "/baseline-stages", Map.of("name", "통합 테스트"));
        assertThat(added.status()).isEqualTo(200);
        long id = added.json().path("id").asLong();
        assertThat(names(stages())).containsExactly("현행 확정", "설계 확정", "개발 착수", "통합 테스트");
        assertThat(adminApi.post("/api/projects/" + p + "/baseline-stages", Map.of("name", "통합 테스트")).json().path("code").asString())
                .isEqualTo("DUPLICATE_NAME");

        assertThat(adminApi.put("/api/projects/" + p + "/baseline-stages/" + id, Map.of("name", "통합 시험")).status()).isEqualTo(200);
        take("통합 끝", id);
        assertThat(adminApi.get("/api/projects/" + p + "/baselines").json().get(0).path("stage").path("name").asString()).isEqualTo("통합 시험");

        TestResponse used = adminApi.delete("/api/projects/" + p + "/baseline-stages/" + id, Map.of());
        assertThat(used.status()).isEqualTo(409);
        assertThat(used.json().path("code").asString()).isEqualTo("STAGE_IN_USE");
        assertThat(adminApi.delete("/api/projects/" + p + "/baseline-stages/" + stageId("개발 착수"), Map.of()).status()).isEqualTo(204);
        assertThat(names(stages())).containsExactly("현행 확정", "설계 확정", "통합 시험");
    }

    /** V32 on a database at V31 with a project and a baseline: the project gets the three, and the baseline is 현행 확정. */
    @Test
    void theMigrationGivesEveryProjectTheDefaultsAndEveryBaselineTheFirst() {
        HikariDataSource live = (HikariDataSource) dataSource;
        String db = "b1_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        jdbc.sql("create database " + db).update();
        try {
            String url = live.getJdbcUrl().replaceFirst("/[^/?]+(\\?|$)", "/" + db + "$1");
            DriverManagerDataSource scratch = new DriverManagerDataSource(url, live.getUsername(), live.getPassword());
            Flyway.configure().dataSource(scratch).locations("classpath:db/migration").target("31").load().migrate();
            JdbcClient old = JdbcClient.create(scratch);
            long project = old.sql("insert into project (code, name) values ('OLD', '옛 프로젝트') returning id").query(Long.class).single();
            long user = old.sql("insert into app_user (login, display_name, password_hash, role) values ('old', '옛 관리자', 'x', 'ADMIN') returning id")
                    .query(Long.class).single();
            old.sql("insert into baseline (project_id, name, created_by, created_at, item_count, link_count, labels) values (?, '현행 기준선', ?, now(), 0, 0, '{}')")
                    .param(project).param(user).update();

            Flyway.configure().dataSource(scratch).locations("classpath:db/migration").target("32").load().migrate();

            assertThat(old.sql("select name from baseline_stage where project_id = ? order by position").param(project).query(String.class).list())
                    .containsExactly("현행 확정", "설계 확정", "개발 착수");
            assertThat(old.sql("select s.name from baseline b join baseline_stage s on s.id = b.stage_id where b.project_id = ?").param(project)
                    .query(String.class).single()).isEqualTo("현행 확정");
        } finally {
            jdbc.sql("drop database " + db + " with (force)").update();
        }
    }
}
