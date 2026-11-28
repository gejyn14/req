package req.template;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.meta.FieldType;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;

@RecordApplicationEvents
class TemplateServiceTest extends IntegrationTest {

    @Autowired TemplateService templates;
    @Autowired ProjectService projects;
    @Autowired ApplicationEvents events;

    private static final UserPrincipal ADMIN = new UserPrincipal(1, "admin", "관리자", Role.ADMIN, Set.of(), false);

    private long newProject() {
        return projects.createProject("P" + UUID.randomUUID().toString().substring(0, 8), "테스트", null);
    }

    private long biz(long project, String code) {
        projects.createBiz(project, code, code);
        return jdbc.sql("select id from biz where project_id = ? and code = ?").param(project).param(code).query(Long.class).single();
    }

    private static List<String> keys(ResolvedTemplate t) {
        return t.fields().stream().map(FieldDef::key).toList();
    }

    @Test
    void seededDefaultsForNewProject() {
        long p = newProject();
        ResolvedTemplate t = templates.resolve(p, ItemType.SCREEN, null);
        assertThat(keys(t)).containsExactly("screen_type", "menu_path", "job_no", "content", "main_function", "functions");
        assertThat(t.fields().get(0).required()).isTrue();
        assertThat(t.fields().get(0).options()).isEqualTo(Map.of("choices", List.of("조회", "등록", "처리", "출력", "팝업")));
        assertThat(t.statuses()).containsExactly("작성중", "검토중", "작성완료");
        assertThat(templates.resolve(p, ItemType.SCREEN_IO, null).statuses()).isEmpty();
        for (ItemType type : ItemType.values()) assertThat(templates.resolve(p, type, null).fields()).isNotEmpty();
    }

    @Test
    void bootstrapProjectHasTemplates() {
        long p = jdbc.sql("select id from project where code = 'SWJ'").query(Long.class).single();
        assertThat(templates.resolve(p, ItemType.TABLE_COLUMN, null).fields()).hasSize(6);
    }

    @Test
    void bizOverrideAddsAndHides() {
        long p = newProject();
        long mg = biz(p, "MG");
        long ac = biz(p, "AC");
        FieldDef added = templates.addField(ADMIN, p, ItemType.SCREEN, "결재 단계", FieldType.TEXT, Map.of(), false, mg);
        assertThat(added.key()).matches("f\\d+");
        templates.setHidden(ADMIN, p, ItemType.SCREEN, mg, Set.of("menu_path"));
        assertThat(keys(templates.resolve(p, ItemType.SCREEN, mg))).contains(added.key()).doesNotContain("menu_path");
        assertThat(keys(templates.resolve(p, ItemType.SCREEN, ac))).contains("menu_path").doesNotContain(added.key());
        assertThat(keys(templates.resolve(p, ItemType.SCREEN, null))).contains("menu_path").doesNotContain(added.key());
        assertThatThrownBy(() -> templates.setHidden(ADMIN, p, ItemType.SCREEN, mg, Set.of("nope")))
                .isInstanceOf(ApiException.class);
    }

    @Test
    void versionBumpsAndEventPublished() {
        long p = newProject();
        int v = templates.resolve(p, ItemType.GOAL, null).version();
        templates.addField(ADMIN, p, ItemType.GOAL, "메모", FieldType.TEXT, Map.of(), false, null);
        assertThat(templates.resolve(p, ItemType.GOAL, null).version()).isEqualTo(v + 1);
        assertThat(events.stream(TemplateChangedEvent.class)
                .filter(e -> e.projectId() == p && e.type() == ItemType.GOAL && e.version() == v + 1)).hasSize(1);
    }

    @Test
    void fieldLifecycle() {
        long p = newProject();
        FieldDef a = templates.addField(ADMIN, p, ItemType.GOAL, "A", FieldType.SELECT, Map.of("choices", List.of("x", " y ", "x")), true, null);
        assertThat(a.options()).isEqualTo(Map.of("choices", List.of("x", "y")));
        assertThatThrownBy(() -> templates.addField(ADMIN, p, ItemType.GOAL, "B", FieldType.SELECT, Map.of(), false, null))
                .isInstanceOf(ApiException.class);
        templates.updateField(ADMIN, p, ItemType.GOAL, a.key(), "A2", Map.of("choices", List.of("z")), false);
        FieldDef u = templates.resolve(p, ItemType.GOAL, null).fields().stream().filter(f -> f.key().equals(a.key())).findFirst().orElseThrow();
        assertThat(u.label()).isEqualTo("A2");
        assertThat(u.required()).isFalse();
        assertThat(u.options()).isEqualTo(Map.of("choices", List.of("z")));

        FieldDef b = templates.addField(ADMIN, p, ItemType.GOAL, "B", FieldType.TEXT, Map.of(), false, null);
        templates.reorder(ADMIN, p, ItemType.GOAL, List.of(b.key(), a.key(), "description"));
        assertThat(keys(templates.resolve(p, ItemType.GOAL, null))).containsExactly(b.key(), a.key(), "description");

        templates.deleteField(ADMIN, p, ItemType.GOAL, a.key());
        assertThat(keys(templates.resolve(p, ItemType.GOAL, null))).containsExactly(b.key(), "description");
        assertThat(jdbc.sql("select count(*) from template_field where key = ? and deleted_at is not null").param(a.key())
                .query(Long.class).single()).isEqualTo(1L);

        templates.setStatuses(ADMIN, p, ItemType.GOAL, List.of(" 열림 ", "닫힘"));
        assertThat(templates.resolve(p, ItemType.GOAL, null).statuses()).containsExactly("열림", "닫힘");
        assertThatThrownBy(() -> templates.setStatuses(ADMIN, p, ItemType.SCREEN_IO, List.of("x"))).isInstanceOf(ApiException.class);

        // a 산출물 keeps 작성완료: 필수 칸 and 구현 진행 count on it
        assertThatThrownBy(() -> templates.setStatuses(ADMIN, p, ItemType.SCREEN, List.of("작성중", "완료"))).isInstanceOfSatisfying(ApiException.class, e -> {
            assertThat(e.code()).isEqualTo("DONE_STATUS");
            assertThat(e.getMessage()).isEqualTo("화면의 상태에는 작성완료가 있어야 합니다. 필수 칸을 다 채운 산출물만 이 상태가 되고 구현 진행이 이 상태를 셉니다.");
        });
        templates.setStatuses(ADMIN, p, ItemType.SCREEN, List.of("작성중", "작성완료", "보류"));
        assertThat(templates.resolve(p, ItemType.SCREEN, null).statuses()).containsExactly("작성중", "작성완료", "보류");
    }

    @Test
    void nonAdminRejected() {
        long p = newProject();
        UserPrincipal ba = new UserPrincipal(2, "ba", "BA", Role.BA, Set.of(), false);
        assertThatThrownBy(() -> templates.addField(ba, p, ItemType.GOAL, "x", FieldType.TEXT, Map.of(), false, null))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("FORBIDDEN"));
    }

    @Test
    void copyTemplatesFromProject() {
        long a = newProject();
        FieldDef f = templates.addField(ADMIN, a, ItemType.PROGRAM, "추가", FieldType.TEXT, Map.of(), true, null);
        templates.setStatuses(ADMIN, a, ItemType.PROGRAM, List.of("하나", "작성완료"));
        long b = projects.createProject("C" + UUID.randomUUID().toString().substring(0, 8), "복사", a);
        ResolvedTemplate t = templates.resolve(b, ItemType.PROGRAM, null);
        assertThat(keys(t)).contains(f.key());
        assertThat(t.statuses()).containsExactly("하나", "작성완료");
        assertThat(t.version()).isEqualTo(1);
    }

    @Test
    void restEndpoints() {
        TestSession admin = admin();
        long p = jdbc.sql("select id from project where code = 'SWJ'").query(Long.class).single();
        TestResponse added = admin.post("/api/admin/projects/" + p + "/templates/UNIT_TEST/fields",
                Map.of("label", "비고" + UUID.randomUUID().toString().substring(0, 4), "type", "TEXT", "required", false, "options", Map.of()));
        assertThat(added.status()).isEqualTo(200);
        String key = added.json().path("key").asString();
        TestResponse read = user(Role.VIEWER).get("/api/projects/" + p + "/templates/UNIT_TEST?biz=");
        assertThat(read.status()).isEqualTo(200);
        assertThat(read.json().toString()).contains(key);
        assertThat(user(Role.VIEWER).post("/api/admin/projects/" + p + "/templates/UNIT_TEST/fields", Map.of("label", "x", "type", "TEXT")).status())
                .isEqualTo(403);
        assertThat(user(Role.VIEWER).get("/api/admin/projects/" + p + "/templates/UNIT_TEST/overrides?biz=1").status()).isEqualTo(403);
        assertThat(admin.delete("/api/admin/projects/" + p + "/templates/UNIT_TEST/fields/" + key, null).status()).isEqualTo(200);
    }
}
