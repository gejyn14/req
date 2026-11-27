package req.template;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * F45: a new 업무 takes the 업무별 설정 of another (hidden common fields and the fields it added) in one step, after a preview
 * of what changes per type, and the step can be undone.
 */
class TemplateCopyTest extends IntegrationTest {

    @Autowired ProjectService projects;
    @Autowired ItemService items;
    @Autowired UserDirectory directory;

    private long p;
    private long source;
    private long target;
    private TestSession admin;
    private UserPrincipal principal;

    @BeforeEach
    void project() {
        p = projects.createProject("C" + UUID.randomUUID().toString().substring(0, 8), "복사", null);
        source = projects.createBiz(p, "SRC", "업무 3").id();
        target = projects.createBiz(p, "NEW", "K5 신규팀").id();
        admin = admin();
        principal = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        hide(source, "SCREEN", "job_no");
        addField(source, "SCREEN", "관련 규정", "TEXT", true);
        hide(source, "PROGRAM", "source_path");
        addField(source, "PROGRAM", "배치 주기", "TEXT", false);
        addField(target, "SCREEN", "신규팀 메모", "TEXT", false);
        hide(target, "SCREEN", "menu_path");
    }

    private String admin(String type) {
        return "/api/admin/projects/" + p + "/templates/" + type;
    }

    private void hide(long biz, String type, String... keys) {
        assertThat(admin.put(admin(type) + "/hidden", Map.of("bizId", biz, "keys", List.of(keys))).status()).isEqualTo(200);
    }

    private void addField(long biz, String type, String label, String fieldType, boolean required) {
        assertThat(admin.post(admin(type) + "/fields", Map.of("label", label, "type", fieldType, "required", required, "bizId", biz)).status())
                .isEqualTo(200);
    }

    private JsonNode overrides(long biz, String type) {
        return admin.get(admin(type) + "/overrides?biz=" + biz).json();
    }

    private static List<String> texts(JsonNode array, String field) {
        List<String> out = new ArrayList<>();
        for (JsonNode n : array) out.add(field == null ? n.asString() : n.path(field).asString());
        return out;
    }

    private String copies() {
        return "/api/admin/projects/" + p + "/template-copies";
    }

    private TestResponse copy(TestSession s, String... types) {
        return s.post(copies(), Map.of("from", source, "to", target, "types", List.of(types)));
    }

    private JsonNode type(JsonNode changes, String type) {
        for (JsonNode c : changes) if (c.path("type").asString().equals(type)) return c;
        return null;
    }

    @Test
    void thePreviewTellsPerTypeWhatWouldChange() {
        TestResponse r = admin.get(copies() + "/preview?from=" + source + "&to=" + target);
        assertThat(r.status()).as("%s", r.json()).isEqualTo(200);
        assertThat(texts(r.json(), "type")).as("only the types that change").containsExactly("SCREEN", "PROGRAM");

        JsonNode screen = type(r.json(), "SCREEN");
        assertThat(texts(screen.path("hide"), "label")).containsExactly("업무번호");
        assertThat(texts(screen.path("show"), "label")).containsExactly("메뉴 경로");
        assertThat(texts(screen.path("add"), "label")).containsExactly("관련 규정");
        assertThat(screen.path("add").get(0).path("required").asBoolean()).isTrue();
        assertThat(texts(screen.path("own"), null)).as("kept as they are").containsExactly("신규팀 메모");

        JsonNode program = type(r.json(), "PROGRAM");
        assertThat(texts(program.path("hide"), "label")).containsExactly("소스 위치");
        assertThat(texts(program.path("add"), "label")).containsExactly("배치 주기");
        assertThat(overrides(target, "SCREEN").path("hidden").toString()).as("a preview changes nothing").contains("menu_path");
    }

    @Test
    void aCopyMakesTheChosenTypesLikeTheSourceAndKeepsTheTargetsOwnFields() {
        TestResponse r = copy(admin, "SCREEN");
        assertThat(r.status()).as("%s", r.json()).isEqualTo(200);

        JsonNode screen = overrides(target, "SCREEN");
        assertThat(texts(screen.path("hidden"), null)).containsExactly("job_no");
        assertThat(texts(screen.path("added"), "label")).containsExactlyInAnyOrder("신규팀 메모", "관련 규정");
        assertThat(texts(overrides(target, "PROGRAM").path("added"), "label")).as("a type not chosen stays").isEmpty();

        TestResponse again = copy(admin, "SCREEN", "PROGRAM");
        assertThat(texts(again.json().path("changes"), "type")).as("SCREEN already matches").containsExactly("PROGRAM");
        TestResponse nothing = copy(admin, "SCREEN", "PROGRAM");
        assertThat(nothing.status()).isEqualTo(200);
        assertThat(nothing.json().path("changes")).as("nothing left to copy").isEmpty();

        JsonNode list = admin.get(copies() + "?biz=" + target).json();
        assertThat(list).as("one history row per copy that changed something").hasSize(2);
        assertThat(list.get(0).path("from").path("name").asString()).isEqualTo("업무 3");
        assertThat(texts(list.get(0).path("changes"), "type")).containsExactly("PROGRAM");
    }

    @Test
    void undoTakesBackWhatTheCopyChangedAndLeavesLaterEdits() {
        long id = copy(admin, "SCREEN", "PROGRAM").json().path("id").asLong();
        hide(target, "SCREEN", "job_no", "content");

        TestResponse undo = admin.post(copies() + "/" + id + "/undo", Map.of());
        assertThat(undo.status()).as("%s", undo.json()).isEqualTo(200);
        JsonNode screen = overrides(target, "SCREEN");
        assertThat(texts(screen.path("hidden"), null)).as("menu_path hidden again, job_no shown, the later content kept")
                .containsExactlyInAnyOrder("menu_path", "content");
        assertThat(texts(screen.path("added"), "label")).containsExactly("신규팀 메모");
        assertThat(texts(overrides(target, "PROGRAM").path("added"), "label")).isEmpty();
        assertThat(texts(overrides(target, "PROGRAM").path("hidden"), null)).isEmpty();
        assertThat(admin.get(copies() + "?biz=" + target).json().get(0).path("undoneAt").asString()).isNotBlank();

        assertThat(admin.post(copies() + "/" + id + "/undo", Map.of()).status()).as("a second undo changes nothing").isEqualTo(200);
        assertThat(texts(overrides(target, "SCREEN").path("hidden"), null)).containsExactlyInAnyOrder("menu_path", "content");
    }

    private static String key(JsonNode fields, String label) {
        for (JsonNode f : fields) if (f.path("label").asString().equals(label)) return f.path("key").asString();
        throw new AssertionError(label + " not in " + fields);
    }

    private void item(long biz, ItemType type, String name, Map<String, Object> fields) {
        Map<String, Object> values = new HashMap<>(fields);
        values.put("name", name);
        values.put("biz", biz);
        var r = items.apply(principal, p, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
    }

    @Test
    void undoSaysFirstHowManyItemsHaveValuesInTheFieldsItTakesOffTheLists() {
        long id = copy(admin, "SCREEN", "PROGRAM").json().path("id").asLong();
        String rule = key(overrides(target, "SCREEN").path("added"), "관련 규정");
        String cycle = key(overrides(target, "PROGRAM").path("added"), "배치 주기");
        item(target, ItemType.SCREEN, "규정 있는 화면", Map.of("fields." + rule, "제12조"));
        item(target, ItemType.SCREEN, "규정 있는 화면 2", Map.of("fields." + rule, "제3조"));
        item(target, ItemType.SCREEN, "규정 없는 화면", Map.of());
        item(target, ItemType.PROGRAM, "매일 도는 프로그램", Map.of("fields." + cycle, "매일"));
        item(source, ItemType.SCREEN, "다른 업무의 화면", Map.of("fields." + key(overrides(source, "SCREEN").path("added"), "관련 규정"), "제1조"));

        TestResponse ask = admin.get(copies() + "/" + id + "/undo");
        assertThat(ask.status()).as("%s", ask.json()).isEqualTo(200);
        assertThat(ask.json().path("filled").asInt()).as("items of the target with a value in a field undo takes off").isEqualTo(3);
        assertThat(texts(ask.json().path("fields"), "label")).containsExactly("관련 규정", "배치 주기");
        assertThat(ask.json().path("fields").get(0).path("filled").asInt()).isEqualTo(2);
        assertThat(texts(overrides(target, "SCREEN").path("added"), "label")).as("asking changes nothing").contains("관련 규정");
        assertThat(user(Role.BA).get(copies() + "/" + id + "/undo").status()).isEqualTo(403);

        admin.post(copies() + "/" + id + "/undo", Map.of());
        assertThat(admin.get(copies() + "/" + id + "/undo").json().path("filled").asInt()).as("an undone copy takes nothing off").isZero();
    }

    @Test
    void aCopiedFieldTheTargetRenamedIsMatchedByItsKeyOnTheNextCopy() {
        copy(admin, "SCREEN");
        String rule = key(overrides(target, "SCREEN").path("added"), "관련 규정");
        assertThat(admin.patch("/api/projects/" + p + "/templates/SCREEN/biz-fields/" + rule + "?biz=" + target, Map.of("label", "적용 규정")).status())
                .isEqualTo(200);

        TestResponse preview = admin.get(copies() + "/preview?from=" + source + "&to=" + target);
        assertThat(type(preview.json(), "SCREEN")).as("the renamed field is the copied one: nothing to add").isNull();
        assertThat(copy(admin, "SCREEN").json().path("changes")).isEmpty();
        assertThat(texts(overrides(target, "SCREEN").path("added"), "label")).containsExactlyInAnyOrder("신규팀 메모", "적용 규정");

        String sourceRule = key(overrides(source, "SCREEN").path("added"), "관련 규정");
        assertThat(admin.patch("/api/projects/" + p + "/templates/SCREEN/biz-fields/" + sourceRule + "?biz=" + source, Map.of("label", "근거 규정"))
                .status()).isEqualTo(200);
        assertThat(type(admin.get(copies() + "/preview?from=" + source + "&to=" + target).json(), "SCREEN"))
                .as("nor when the source renames it").isNull();
    }

    @Test
    void onlyWhoRegistersTeamsCopiesBetweenTwoBizOfTheProject() {
        assertThat(copy(user(Role.BA), "SCREEN").status()).isEqualTo(403);
        assertThat(admin.post(copies(), Map.of("from", source, "to", source, "types", List.of("SCREEN"))).status()).isEqualTo(400);
        long elsewhere = projects.createBiz(projects.createProject("C" + UUID.randomUUID().toString().substring(0, 8), "다른", null), "OUT", "밖").id();
        assertThat(admin.post(copies(), Map.of("from", elsewhere, "to", target, "types", List.of("SCREEN"))).status()).isEqualTo(400);
        assertThat(copy(user(Role.PM), "SCREEN").status()).isEqualTo(200);
    }
}
