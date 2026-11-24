package req.template;

import static org.assertj.core.api.Assertions.assertThat;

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
import req.meta.FieldType;
import req.meta.ItemType;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;

/** 열 추가: a BA adds, renames and deletes the columns of their own 업무 through /biz-fields. */
@RecordApplicationEvents
class BizFieldTest extends IntegrationTest {

    @Autowired TemplateService templates;
    @Autowired ApplicationEvents events;

    private long project() {
        return jdbc.sql("select min(id) from project").query(Long.class).single();
    }

    private long biz(String code) {
        return jdbc.sql("select id from biz where project_id = ? and code = ?").param(project()).param(code).query(Long.class).single();
    }

    private String fields(long biz) {
        return "/api/projects/" + project() + "/templates/SCREEN/biz-fields?biz=" + biz;
    }

    private String field(String key) {
        return "/api/projects/" + project() + "/templates/SCREEN/biz-fields/" + key;
    }

    private static String label() {
        return "결재 단계 " + UUID.randomUUID().toString().substring(0, 6);
    }

    private List<String> keys(Long biz) {
        return templates.resolve(project(), ItemType.SCREEN, biz).fields().stream().map(FieldDef::key).toList();
    }

    private FieldDef def(Long biz, String key) {
        return templates.resolve(project(), ItemType.SCREEN, biz).fields().stream().filter(f -> f.key().equals(key)).findFirst().orElseThrow();
    }

    @Test
    void baAddsFieldToOwnBiz() {
        TestSession ba = user(Role.BA, "MG");
        user(Role.BA, "AC");
        long mg = biz("MG");
        long ac = biz("AC");
        int version = templates.resolve(project(), ItemType.SCREEN, null).version();
        String l = label();
        TestResponse r = ba.post(fields(mg), Map.of("label", l, "type", "SELECT", "options", Map.of("choices", List.of("기안", "결재")),
                "required", true));
        assertThat(r.status()).isEqualTo(200);
        String key = r.json().path("key").asString();
        assertThat(key).matches("f\\d+");
        assertThat(r.json().path("bizId").asLong()).isEqualTo(mg);
        assertThat(r.json().path("label").asString()).isEqualTo(l);

        assertThat(keys(mg)).contains(key);
        assertThat(keys(ac)).doesNotContain(key);
        assertThat(keys(null)).doesNotContain(key);
        assertThat(def(mg, key).options()).isEqualTo(Map.of("choices", List.of("기안", "결재")));
        assertThat(def(mg, key).required()).isTrue();
        assertThat(templates.resolve(project(), ItemType.SCREEN, null).version()).isEqualTo(version + 1);

        // The same path as the admin's addField: one version bump and one TemplateChangedEvent (recorded on this thread).
        UserPrincipal asBa = new UserPrincipal(0, "ba", "BA", Role.BA, Set.of(mg), false);
        FieldDef direct = templates.addBizField(asBa, project(), ItemType.SCREEN, mg, label(), FieldType.TEXT, null, false);
        assertThat(direct.bizId()).isEqualTo(mg);
        assertThat(events.stream(TemplateChangedEvent.class)
                .filter(e -> e.projectId() == project() && e.type() == ItemType.SCREEN && e.version() == version + 2)).hasSize(1);
    }

    @Test
    void baCannotAddToOtherBiz() {
        TestSession ba = user(Role.BA, "MG");
        user(Role.BA, "AC");
        int version = templates.resolve(project(), ItemType.SCREEN, null).version();
        TestResponse r = ba.post(fields(biz("AC")), Map.of("label", label(), "type", "TEXT"));
        assertThat(r.status()).isEqualTo(403);
        assertThat(r.json().path("code").asString()).isEqualTo("FORBIDDEN");
        assertThat(templates.resolve(project(), ItemType.SCREEN, null).version()).isEqualTo(version);
    }

    @Test
    void devCannotAdd() {
        TestSession dev = user(Role.DEV, "MG");
        TestResponse r = dev.post(fields(biz("MG")), Map.of("label", label(), "type", "TEXT"));
        assertThat(r.status()).isEqualTo(403);
        assertThat(r.json().path("code").asString()).isEqualTo("FORBIDDEN");
        assertThat(user(Role.VIEWER, "MG").post(fields(biz("MG")), Map.of("label", label(), "type", "TEXT")).status()).isEqualTo(403);
        assertThat(user(Role.BUSINESS, "MG").post(fields(biz("MG")), Map.of("label", label(), "type", "TEXT")).status()).isEqualTo(403);
    }

    @Test
    void baCannotEditProjectWideField() {
        TestSession ba = user(Role.BA, "MG");
        long mg = biz("MG");
        String before = def(null, "menu_path").label();
        TestResponse patch = ba.patch(field("menu_path") + "?biz=" + mg, Map.of("label", "바꿈", "options", Map.of(), "required", false));
        assertThat(patch.status()).isEqualTo(403);
        assertThat(patch.json().path("code").asString()).isEqualTo("FORBIDDEN");
        assertThat(ba.patch(field("menu_path"), Map.of("label", "바꿈", "required", false)).status()).isEqualTo(403);
        assertThat(ba.delete(field("menu_path"), null).status()).isEqualTo(403);
        assertThat(admin().delete(field("menu_path"), null).status()).isEqualTo(403); // the admin pages own project-wide fields
        assertThat(def(null, "menu_path").label()).isEqualTo(before);
        assertThat(keys(null)).contains("menu_path");
    }

    @Test
    void baRenamesAndDeletesOwnBizField() {
        TestSession ba = user(Role.BA, "MG");
        TestSession other = user(Role.BA, "AC");
        TestSession sameBiz = user(Role.BA, "MG");
        long mg = biz("MG");
        String key = ba.post(fields(mg), Map.of("label", label(), "type", "TEXT")).json().path("key").asString();
        int version = templates.resolve(project(), ItemType.SCREEN, null).version();

        assertThat(other.patch(field(key), Map.of("label", "남의 열", "required", false)).status()).isEqualTo(403);
        assertThat(ba.patch(field(key) + "?biz=" + biz("AC"), Map.of("label", "다른 업무", "required", false)).status()).isEqualTo(403);
        // 형식 stays: the biz endpoints take only label, options and required.
        TestResponse renamed = sameBiz.patch(field(key), Map.of("label", "결재 상태", "type", "NUMBER", "required", true));
        assertThat(renamed.status()).isEqualTo(200);
        assertThat(renamed.json().path("label").asString()).isEqualTo("결재 상태");
        assertThat(def(mg, key).label()).isEqualTo("결재 상태");
        assertThat(def(mg, key).type()).isEqualTo(FieldType.TEXT);
        assertThat(def(mg, key).required()).isTrue();
        assertThat(templates.resolve(project(), ItemType.SCREEN, null).version()).isEqualTo(version + 1);

        assertThat(other.delete(field(key), null).status()).isEqualTo(403);
        assertThat(user(Role.DEV, "MG").delete(field(key), null).status()).isEqualTo(403);
        assertThat(ba.delete(field(key) + "?biz=" + mg, null).status()).isEqualTo(200);
        assertThat(keys(mg)).doesNotContain(key);
        assertThat(jdbc.sql("select count(*) from template_field where key = ? and deleted_at is not null").param(key)
                .query(Long.class).single()).isEqualTo(1L);
        assertThat(templates.resolve(project(), ItemType.SCREEN, null).version()).isEqualTo(version + 2);
        assertThat(ba.delete(field(key), null).status()).isEqualTo(404);

        // ADMIN may use the same endpoints for any 업무.
        TestResponse byAdmin = admin().post(fields(biz("AC")), Map.of("label", label(), "type", "BOOLEAN"));
        assertThat(byAdmin.status()).isEqualTo(200);
        assertThat(admin().delete(field(byAdmin.json().path("key").asString()), null).status()).isEqualTo(200);
    }
}
