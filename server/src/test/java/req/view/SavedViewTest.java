package req.view;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import req.auth.Role;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

class SavedViewTest extends IntegrationTest {

    private static final Map<String, Object> CONFIG = Map.of(
            "sort", List.of(Map.of("key", "name", "dir", "asc")), "rowLines", 3, "groupBy", "status");

    private long project() {
        return jdbc.sql("select min(id) from project").query(Long.class).single();
    }

    private long biz(String code) {
        return jdbc.sql("select id from biz where project_id = ? and code = ?").param(project()).param(code).query(Long.class).single();
    }

    private String views(String type) {
        return "/api/projects/" + project() + "/views?type=" + type;
    }

    private static List<Long> ids(TestResponse r) {
        List<Long> out = new ArrayList<>();
        for (JsonNode n : r.json()) out.add(n.path("id").asLong());
        return out;
    }

    private static Map<String, Object> body(String name, Long bizId, Object config) {
        var m = new java.util.HashMap<String, Object>();
        m.put("name", name);
        m.put("bizId", bizId);
        m.put("config", config);
        return m;
    }

    @Test
    void personalViewOnlyOwner() {
        TestSession owner = user(Role.DEV, "MG");
        TestSession other = user(Role.DEV, "MG");
        TestResponse made = owner.post(views("SCREEN"), body("내 정렬", null, CONFIG));
        assertThat(made.status()).isEqualTo(200);
        long id = made.json().path("id").asLong();
        assertThat(made.json().path("bizId").isNull()).isTrue();
        assertThat(made.json().path("config").path("rowLines").asInt()).isEqualTo(3);
        assertThat(made.json().path("editable").asBoolean()).isTrue();

        assertThat(ids(owner.get(views("SCREEN")))).contains(id);
        assertThat(ids(other.get(views("SCREEN")))).doesNotContain(id);
        assertThat(ids(owner.get(views("PROGRAM")))).doesNotContain(id);

        assertThat(other.patch("/api/views/" + id, Map.of("name", "남의 것")).status()).isEqualTo(403);
        assertThat(other.delete("/api/views/" + id, null).status()).isEqualTo(403);
        TestResponse renamed = owner.patch("/api/views/" + id, Map.of("name", "이름 바꿈", "config", Map.of("rowLines", 1)));
        assertThat(renamed.status()).isEqualTo(200);
        assertThat(renamed.json().path("name").asString()).isEqualTo("이름 바꿈");
        assertThat(renamed.json().path("config").path("rowLines").asInt()).isEqualTo(1);
        assertThat(admin().patch("/api/views/" + id, Map.of("name", "관리자")).status()).isEqualTo(403);
        assertThat(owner.delete("/api/views/" + id, null).status()).isEqualTo(200);
        assertThat(ids(owner.get(views("SCREEN")))).doesNotContain(id);
        assertThat(owner.patch("/api/views/" + id, Map.of("name", "x")).status()).isEqualTo(404);
    }

    @Test
    void sharedBizViewEditableByBaOfThatBiz() {
        TestSession ba = user(Role.BA, "MG");
        TestSession baSame = user(Role.BA, "MG");
        TestSession baOther = user(Role.BA, "AC");
        TestSession devSame = user(Role.DEV, "MG");
        long mg = biz("MG");
        TestResponse made = ba.post(views("SCREEN"), body("증거금 공유", mg, CONFIG));
        assertThat(made.status()).isEqualTo(200);
        long id = made.json().path("id").asLong();
        assertThat(made.json().path("bizId").asLong()).isEqualTo(mg);
        assertThat(made.json().path("ownerId").isNull()).isTrue();

        // Everyone reads shared views of the type; only BA of that 업무 and ADMIN may change them.
        assertThat(ids(baOther.get(views("SCREEN")))).contains(id);
        TestResponse seenByDev = devSame.get(views("SCREEN"));
        assertThat(ids(seenByDev)).contains(id);
        for (JsonNode n : seenByDev.json()) if (n.path("id").asLong() == id) assertThat(n.path("editable").asBoolean()).isFalse();

        assertThat(baSame.patch("/api/views/" + id, Map.of("config", Map.of("frozen", 1))).status()).isEqualTo(200);
        assertThat(baOther.patch("/api/views/" + id, Map.of("name", "x")).status()).isEqualTo(403);
        assertThat(devSame.patch("/api/views/" + id, Map.of("name", "x")).status()).isEqualTo(403);
        assertThat(devSame.delete("/api/views/" + id, null).status()).isEqualTo(403);
        assertThat(admin().patch("/api/views/" + id, Map.of("name", "관리자 수정")).status()).isEqualTo(200);
        assertThat(admin().post(views("SCREEN"), body("관리자 공유", biz("AC"), Map.of())).status()).isEqualTo(200);
        assertThat(baOther.post(views("SCREEN"), body("남의 업무", mg, Map.of())).status()).isEqualTo(403);
        assertThat(baSame.delete("/api/views/" + id, null).status()).isEqualTo(200);
    }

    @Test
    void viewerCannotCreateShared() {
        TestSession viewer = user(Role.VIEWER, "MG");
        TestResponse shared = viewer.post(views("SCREEN"), body("공유", biz("MG"), CONFIG));
        assertThat(shared.status()).isEqualTo(403);
        assertThat(shared.json().path("code").asString()).isEqualTo("FORBIDDEN");
        assertThat(user(Role.BUSINESS, "MG").post(views("BIZ_REQ"), body("공유", biz("MG"), CONFIG)).status()).isEqualTo(403);
        // A personal view is open to every signed-in role.
        assertThat(viewer.post(views("SCREEN"), body("내 보기", null, CONFIG)).status()).isEqualTo(200);
    }

    @Test
    void configIsAViewStateObjectOfAtMost64KB() {
        TestSession s = user(Role.DEV, "MG");
        for (Object bad : List.<Object>of(List.of(1, 2), "text", Map.of("columns", List.of(), "secret", 1))) {
            TestResponse r = s.post(views("SCREEN"), body("잘못된 설정", null, bad));
            assertThat(r.status()).as(String.valueOf(bad)).isEqualTo(400);
            assertThat(r.json().path("code").asString()).isEqualTo("INVALID_REQUEST");
        }
        assertThat(s.post(views("SCREEN"), body("설정 없음", null, null)).status()).isEqualTo(400);
        assertThat(s.post(views("SCREEN"), body(" ", null, Map.of())).status()).isEqualTo(400);
        String big = "가".repeat(22_000); // 66,000 bytes in UTF-8
        TestResponse tooBig = s.post(views("SCREEN"), body("큰 설정", null, Map.of("groupBy", big)));
        assertThat(tooBig.status()).isEqualTo(400);
        assertThat(tooBig.json().path("code").asString()).isEqualTo("INVALID_REQUEST");
        Map<String, Object> all = Map.of("columns", List.of(Map.of("key", "name", "width", 300, "hidden", false)), "frozen", 2,
                "sort", List.of(), "filters", List.of(Map.of("key", "biz", "op", "empty")), "groupBy", "status", "rowLines", 1);
        TestResponse ok = s.post(views("SCREEN"), body("모든 키", null, all));
        assertThat(ok.status()).isEqualTo(200);
        long id = ok.json().path("id").asLong();
        assertThat(s.patch("/api/views/" + id, Map.of("config", Map.of("nope", true))).status()).isEqualTo(400);
        assertThat(s.post("/api/projects/" + project() + "/views?type=NOPE", body("x", null, Map.of())).status()).isEqualTo(400);
    }

    @Test
    void checkConstraintRejectsBothNull() {
        long creator = jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single();
        String insert = """
                insert into saved_view (project_id, item_type, name, owner_id, biz_id, config, created_by)
                values (?, 'SCREEN', 'x', ?, ?, '{}'::jsonb, ?)""";
        assertThatThrownBy(() -> jdbc.sql(insert).param(project()).param(null).param(null).param(creator).update())
                .isInstanceOf(DataIntegrityViolationException.class);
        user(Role.BA, "MG");
        assertThatThrownBy(() -> jdbc.sql(insert).param(project()).param(creator).param(biz("MG")).param(creator).update())
                .isInstanceOf(DataIntegrityViolationException.class);
    }
}
