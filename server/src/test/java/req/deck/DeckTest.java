package req.deck;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.List;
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
