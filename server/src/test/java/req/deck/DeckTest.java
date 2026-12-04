package req.deck;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestSession.Part;
import tools.jackson.databind.JsonNode;

class DeckTest extends IntegrationTest {

    @Autowired DeckService decks;

    private long project;
    private String code;
    private long biz;
    private TestSession business;

    @BeforeEach
    void setUp() {
        code = "DK" + UUID.randomUUID().toString().substring(0, 6);
        business = user(Role.BUSINESS, code);
        project = jdbc.sql("select min(id) from project").query(Long.class).single();
        biz = jdbc.sql("select id from biz where project_id = ? and code = ?").param(project).param(code).query(Long.class).single();
    }

    @Test
    void aPptIsKeptAsItCame_readForItsText_andDrawnSlideBySlide_andItsNextFileIsVersionTwo() throws Exception {
        byte[] v1 = SamplePptx.twoSlides("");
        TestResponse up = create(business, "주문 화면 기획.pptx", v1);
        assertThat(up.status()).as(up.json().toString()).isEqualTo(200);
        long id = up.json().path("id").asLong();
        assertThat(up.json().path("title").asString()).isEqualTo("주문 화면 기획");
        assertThat(up.json().path("canUpload").asBoolean()).isTrue();
        assertThat(up.json().path("slides").valueStream().map(s -> s.path("title").asString())).containsExactly("주문 가능 수량 조회", "미수 계좌 팝업");

        JsonNode ready = drawn(id);
        assertThat(ready.path("slides").valueStream().map(s -> s.path("state").asString())).containsOnly("READY");
        TestResponse image = business.get("/api/decks/" + id + "/versions/1/slides/1/image");
        assertThat(image.status()).isEqualTo(200);
        assertThat(image.header("Content-Type")).isEqualTo("image/png");
        assertThat(pngWidth(image.body())).isEqualTo(DeckDrawer.WIDTH);
        assertThat(pngWidth(business.get("/api/decks/" + id + "/versions/1/slides/2/thumb").body())).isEqualTo(DeckDrawer.THUMB_WIDTH);
        assertThat(business.get("/api/decks/" + id + "/versions/1/slides/3/image").status()).isEqualTo(404);
        assertThat(business.get("/api/decks/" + id + "/versions/1/file").body()).isEqualTo(v1);

        var texts = decks.texts(id, 1);
        assertThat(texts.getFirst().body()).contains("가능 수량 = 예수금 / 증거금률", "항목 | 설명", "미수 | 0으로 보인다");
        assertThat(texts.getFirst().notes()).isEqualTo("증거금률은 업무 규칙을 따른다");
        JsonNode box = jsonMapper.readTree(texts.getFirst().boxes()).get(1);
        assertThat(List.of(box.path("x").asDouble(), box.path("y").asDouble(), box.path("w").asDouble())).containsExactly(40.0, 120.0, 300.0);
        assertThat(texts.get(1).body()).as("a group's text").isEqualTo("미수 계좌 팝업");

        TestResponse two = user(Role.BA, code).upload("/api/decks/" + id + "/versions",
                List.of(new Part("file", "주문 화면 기획 v2.pptx", SamplePptx.twoSlides(" (신용 제외)"))));
        assertThat(two.status()).as(two.json().toString()).isEqualTo(200);
        assertThat(two.json().path("shown").asInt()).isEqualTo(2);
        assertThat(two.json().path("title").asString()).as("the 기획서 keeps its name").isEqualTo("주문 화면 기획");
        assertThat(two.json().path("versions").valueStream().map(v -> v.path("version").asInt())).containsExactly(2, 1);
        assertThat(business.get("/api/decks/" + id + "?version=1").json().path("shown").asInt()).isEqualTo(1);

        JsonNode list = business.get("/api/projects/" + project + "/decks").json();
        JsonNode mine = list.valueStream().filter(d -> d.path("id").asLong() == id).findFirst().orElseThrow();
        assertThat(mine.path("version").asInt()).isEqualTo(2);
        assertThat(mine.path("bizId").asLong()).isEqualTo(biz);
    }

    @Test
    void onlyTheBaAndHyeoneopOfThe업무Upload_aPptxIsNeeded_andWhoMadeItTakesItAway() throws IOException {
        byte[] ppt = SamplePptx.twoSlides("");
        assertThat(create(user(Role.BUSINESS, "Z" + code), "a.pptx", ppt).status()).as("another 업무's 현업").isEqualTo(403);
        assertThat(create(user(Role.DEV, code), "a.pptx", ppt).status()).as("a developer").isEqualTo(403);
        TestResponse old = create(business, "예전.ppt", ppt);
        assertThat(old.json().path("code").asString()).isEqualTo("OLD_PPT");
        TestResponse junk = create(business, "망가진.pptx", "not a pptx".getBytes(StandardCharsets.UTF_8));
        assertThat(junk.status()).isEqualTo(400);
        assertThat(junk.json().path("code").asString()).isEqualTo("BAD_PPT");

        long id = create(business, "지울 것.pptx", ppt).json().path("id").asLong();
        TestSession other = user(Role.BUSINESS, code);
        assertThat(other.get("/api/decks/" + id).json().path("canDelete").asBoolean()).isFalse();
        assertThat(other.delete("/api/decks/" + id, null).status()).isEqualTo(403);
        assertThat(business.delete("/api/decks/" + id, null).status()).isEqualTo(204);
        assertThat(business.get("/api/decks/" + id).status()).isEqualTo(404);
    }

    @Test
    void a기획서HangsUnderOneRfp요구사항_whoMayUploadToItSetsOrClearsIt_andTheListNarrowsToOneRfp요구사항() throws IOException {
        long goal = item("GOAL", "계좌번호 자릿수 확대");
        long screen = item("SCREEN", "키움주문");
        byte[] ppt = SamplePptx.twoSlides("");
        TestResponse first = business.upload("/api/projects/" + project + "/decks", List.of(new Part("bizId", null, bytes(biz)),
                new Part("goalId", null, bytes(goal)), new Part("file", "키움주문 기획.pptx", ppt)));
        assertThat(first.status()).as(first.json().toString()).isEqualTo(200);
        assertThat(first.json().path("goal").path("name").asString()).isEqualTo("계좌번호 자릿수 확대");
        long one = first.json().path("id").asLong();
        long two = create(business, "하단 바 기획.pptx", ppt).json().path("id").asLong();
        assertThat(business.get("/api/decks/" + two).json().path("goal").isNull()).isTrue();
        assertThat(ids(business.get("/api/projects/" + project + "/decks?goalId=" + goal).json())).containsExactly(one);

        assertThat(user(Role.BUSINESS, "Z" + code).put("/api/decks/" + two + "/goal", Map.of("goalId", goal)).status())
                .as("another 업무's 현업").isEqualTo(403);
        TestResponse notGoal = business.put("/api/decks/" + two + "/goal", Map.of("goalId", screen));
        assertThat(notGoal.json().path("code").asString()).isEqualTo("BAD_GOAL");
        assertThat(business.put("/api/decks/" + two + "/goal", Map.of("goalId", goal)).json().path("goal").path("id").asLong()).isEqualTo(goal);
        assertThat(ids(business.get("/api/projects/" + project + "/decks?goalId=" + goal).json())).containsExactlyInAnyOrder(one, two);
        assertThat(business.put("/api/decks/" + two + "/goal", java.util.Collections.singletonMap("goalId", null)).json().path("goal").isNull()).isTrue();

        jdbc.sql("update item set deleted_at = now() where id = ?").param(goal).update();
        assertThat(business.get("/api/decks/" + one).json().path("goal").isNull()).as("a 과제 in the 휴지통").isTrue();
        assertThat(business.get("/api/projects/" + project + "/decks").json().valueStream().filter(d -> d.path("id").asLong() == one)
                .findFirst().orElseThrow().path("goal").isNull()).isTrue();
    }

    private long item(String type, String name) {
        long admin = jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single();
        return jdbc.sql("""
                insert into item (project_id, item_type, code, name, sort_key, created_by, updated_by) values (?, ?, ?, ?, ?, ?, ?) returning id""")
                .param(project).param(type).param(code + "-" + type).param(name).param(code).param(admin).param(admin).query(Long.class).single();
    }

    private static byte[] bytes(long n) {
        return String.valueOf(n).getBytes(StandardCharsets.UTF_8);
    }

    private static List<Long> ids(JsonNode list) {
        return list.valueStream().map(d -> d.path("id").asLong()).toList();
    }

    @Test
    void anExcelIsKeptAsItCame_readIntoSheetsAsExcelShowsThem_andOnlyAnExcelIsItsNextVersion() throws Exception {
        TestResponse up = create(business, "주문 예외사항.xlsx", SampleXlsx.exceptions());
        assertThat(up.status()).as(up.json().toString()).isEqualTo(200);
        long id = up.json().path("id").asLong();
        assertThat(up.json().path("kind").asString()).isEqualTo("XLSX");
        assertThat(up.json().path("title").asString()).isEqualTo("주문 예외사항");
        assertThat(up.json().path("slides").isEmpty()).isTrue();
        JsonNode sheets = up.json().path("sheets");
        assertThat(sheets.valueStream().map(s -> s.path("name").asString())).containsExactly("예외사항", "메모");
        assertThat(sheets.path(0).path("rows").asInt()).isEqualTo(4);
        assertThat(sheets.path(0).path("cols").asInt()).as("the hidden column D has a value").isEqualTo(4);
        assertThat(sheets.path(1).path("hidden").asBoolean()).isTrue();

        TestResponse sheet = business.get("/api/decks/" + id + "/versions/1/sheets/1");
        assertThat(sheet.status()).isEqualTo(200);
        JsonNode grid = sheet.json();
        JsonNode b4 = cell(grid, 3, 1);
        assertThat(b4.path("v").asString()).as("the value the formula last had").isEqualTo("0.8");
        assertThat(b4.path("f").asString()).isEqualTo("B3*2");
        assertThat(cell(grid, 2, 0).path("n").asString()).isEqualTo("미수 동결 계좌 포함");
        assertThat(cell(grid, 2, 2).path("v").asString()).isEqualTo("주문 거부\n안내 팝업");
        JsonNode style = grid.path("styles").path(cell(grid, 1, 0).path("s").asInt());
        assertThat(style.path("bold").asBoolean()).isTrue();
        assertThat(style.path("fill").asString()).isEqualTo("#ffff00");
        assertThat(style.path("align").asString()).isEqualTo("center");
        assertThat(grid.path("styles").path(cell(grid, 2, 2).path("s").asInt()).path("wrap").asBoolean()).isTrue();
        assertThat(grid.path("merges").path(0).valueStream().map(JsonNode::asInt)).containsExactly(0, 0, 0, 2);
        assertThat(grid.path("hiddenCols").valueStream().map(JsonNode::asInt)).containsExactly(3);
        assertThat(grid.path("widths").path(0).asInt()).isGreaterThan(grid.path("widths").path(1).asInt());
        assertThat(business.get("/api/decks/" + id + "/versions/1/sheets/3").status()).isEqualTo(404);

        JsonNode mine = business.get("/api/projects/" + project + "/decks").json().valueStream()
                .filter(d -> d.path("id").asLong() == id).findFirst().orElseThrow();
        assertThat(mine.path("kind").asString()).isEqualTo("XLSX");
        assertThat(mine.path("drawn").asInt()).as("nothing to draw").isEqualTo(mine.path("slides").asInt());

        TestResponse ppt = business.upload("/api/decks/" + id + "/versions", List.of(new Part("file", "a.pptx", SamplePptx.twoSlides(""))));
        assertThat(ppt.json().path("code").asString()).isEqualTo("OTHER_KIND");
        TestResponse two = business.upload("/api/decks/" + id + "/versions", List.of(new Part("file", "주문 예외사항 v2.xlsx", SampleXlsx.exceptions())));
        assertThat(two.json().path("shown").asInt()).isEqualTo(2);
        assertThat(create(business, "예전.xls", SampleXlsx.exceptions()).json().path("code").asString()).isEqualTo("OLD_XLS");
        assertThat(create(business, "매크로.xlsm", SampleXlsx.exceptions()).json().path("code").asString()).isEqualTo("MACRO_XLS");
        assertThat(create(business, "망가진.xlsx", "not a workbook".getBytes(StandardCharsets.UTF_8)).json().path("code").asString())
                .isEqualTo("BAD_XLSX");
    }

    private static JsonNode cell(JsonNode grid, int r, int c) {
        return grid.path("cells").valueStream().filter(x -> x.path("r").asInt() == r && x.path("c").asInt() == c).findFirst()
                .orElseThrow(() -> new AssertionError("no cell " + r + "," + c));
    }

    private TestResponse create(TestSession s, String fileName, byte[] content) {
        return s.upload("/api/projects/" + project + "/decks",
                List.of(new Part("bizId", null, String.valueOf(biz).getBytes(StandardCharsets.UTF_8)), new Part("file", fileName, content)));
    }

    /** The deck once every slide of its newest version is drawn or failed. */
    private JsonNode drawn(long id) throws InterruptedException {
        for (int i = 0; i < 300; i++) {
            JsonNode d = business.get("/api/decks/" + id).json();
            if (d.path("slides").valueStream().noneMatch(s -> s.path("state").asString().equals("DRAWING"))) return d;
            Thread.sleep(100);
        }
        throw new AssertionError("the slides were not drawn in 30 seconds");
    }

    private static int pngWidth(byte[] png) {
        assertThat(png).startsWith((byte) 0x89, (byte) 'P', (byte) 'N', (byte) 'G');
        return ByteBuffer.wrap(png, 16, 4).getInt();
    }
}
