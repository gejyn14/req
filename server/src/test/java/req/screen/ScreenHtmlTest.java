package req.screen;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestSession.Part;

class ScreenHtmlTest extends IntegrationTest {

    @Autowired ProjectService projects;

    private long p;
    private long biz;
    private long screen;

    @BeforeEach
    void setUp() {
        p = projects.createProject("SH" + UUID.randomUUID().toString().substring(0, 6), "화면 HTML", null);
        biz = projects.createBiz(p, "SB", "화면 업무").id();
        screen = create("SCREEN");
    }

    @Test
    void aZipOfPagesIsAVersion_servedToNoSessionInASandbox() throws IOException {
        Map<String, String> files = new LinkedHashMap<>();
        files.put("주문화면/index.html", "<!doctype html><html><head><title>주문</title><link rel=stylesheet href=style.css></head>"
                + "<body><a href=\"popup/상세.html\">상세</a><script>document.title += '!'</script></body></html>");
        files.put("주문화면/style.css", "body { color: #333 }");
        files.put("주문화면/popup/상세.html", "<p>상세</p>");
        files.put("주문화면/설명.docx", "not a screen file");
        files.put("__MACOSX/주문화면/._index.html", "mac leftovers");
        files.put("주문화면/.DS_Store", "mac leftovers");
        TestResponse r = admin().upload("/api/items/" + screen + "/screen-html", List.of(new Part("file", "주문화면.zip", zip(files, StandardCharsets.UTF_8))));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        var v = r.json().path("version");
        assertThat(v.path("version").asInt()).isEqualTo(1);
        assertThat(v.path("entry").asString()).isEqualTo("index.html");
        assertThat(v.path("pages").valueStream().map(n -> n.asString())).containsExactly("index.html", "popup/상세.html");
        assertThat(r.json().path("skipped").valueStream().map(n -> n.asString())).containsExactly("주문화면/설명.docx");
        String base = v.path("base").asString();

        TestResponse page = anon().get(base + "index.html");
        assertThat(page.status()).isEqualTo(200);
        String csp = page.header("Content-Security-Policy");
        assertThat(csp).startsWith("sandbox allow-scripts").doesNotContain("allow-same-origin").contains("default-src 'none'", "frame-ancestors 'self'");
        assertThat(page.header("X-Frame-Options")).isEmpty();
        assertThat(page.header("Set-Cookie")).as("no session for a screen's file").isEmpty();
        String html = new String(page.body(), StandardCharsets.UTF_8);
        assertThat(html).as("the frame script comes first in the head").startsWith("<!doctype html><html><head><script>").contains("<title>주문</title>");
        assertThat(anon().get(base + "style.css").header("Content-Type")).startsWith("text/css");
        assertThat(anon().get(base + "popup/%EC%83%81%EC%84%B8.html").status()).isEqualTo(200);
        assertThat(anon().get(base).status()).as("the folder is its first page").isEqualTo(200);
        assertThat(anon().get(base + "설명.docx").status()).isEqualTo(404);
        assertThat(anon().get(base.replaceAll("[0-9a-f]{32}", "0".repeat(32)) + "index.html").status()).isEqualTo(404);

        TestResponse list = user(Role.BUSINESS).get("/api/items/" + screen + "/screen-html");
        assertThat(list.json().path("canUpload").asBoolean()).isFalse();
        assertThat(list.json().path("versions").get(0).path("files").asInt()).isEqualTo(3);
    }

    @Test
    void looseFilesKeepTheirFolderPaths_andMakeTheNextVersion() {
        admin().upload("/api/items/" + screen + "/screen-html", List.of(new Part("file", "a.html", "<p>a</p>".getBytes(StandardCharsets.UTF_8))));
        TestResponse r = admin().upload("/api/items/" + screen + "/screen-html", List.of(
                new Part("file", "main.html", "<p>main</p>".getBytes(StandardCharsets.UTF_8)),
                new Part("path", null, "화면/pages/main.html".getBytes(StandardCharsets.UTF_8)),
                new Part("file", "list.html", "<p>list</p>".getBytes(StandardCharsets.UTF_8)),
                new Part("path", null, "화면/list.html".getBytes(StandardCharsets.UTF_8))));
        var v = r.json().path("version");
        assertThat(v.path("version").asInt()).isEqualTo(2);
        assertThat(v.path("entry").asString()).as("the shallowest page").isEqualTo("list.html");
        assertThat(v.path("pages").valueStream().map(n -> n.asString())).containsExactly("list.html", "pages/main.html");
        assertThat(admin().get("/api/items/" + screen + "/screen-html").json().path("versions").valueStream().map(n -> n.path("version").asInt()))
                .containsExactly(2, 1);
    }

    @Test
    void aZipFromKoreanWindowsKeepsItsNames() throws IOException {
        TestResponse r = admin().upload("/api/items/" + screen + "/screen-html",
                List.of(new Part("file", "화면.zip", zip(Map.of("조회/메인.html", "<p>x</p>"), Charset.forName("MS949")))));
        assertThat(r.json().path("version").path("entry").asString()).as(r.json().toString()).isEqualTo("메인.html");
    }

    @Test
    void onlyScreensTakeHtml_fromThoseWhoMayEditThem_andItMustHaveAPage() throws IOException {
        byte[] page = "<p>x</p>".getBytes(StandardCharsets.UTF_8);
        long rule = create("RULE");
        TestResponse notScreen = admin().upload("/api/items/" + rule + "/screen-html", List.of(new Part("file", "a.html", page)));
        assertThat(notScreen.status()).isEqualTo(400);
        assertThat(notScreen.json().path("code").asString()).isEqualTo("NOT_A_SCREEN");
        TestSession outsider = user(Role.BA);
        assertThat(outsider.upload("/api/items/" + screen + "/screen-html", List.of(new Part("file", "a.html", page))).status()).isEqualTo(403);
        TestResponse noPage = admin().upload("/api/items/" + screen + "/screen-html",
                List.of(new Part("file", "a.zip", zip(Map.of("style.css", "p {}", "../../escape.html", "<p>x</p>"), StandardCharsets.UTF_8))));
        assertThat(noPage.status()).isEqualTo(400);
        assertThat(noPage.json().path("code").asString()).isEqualTo("NO_HTML");
    }

    @Test
    void aRequirementHasOneSpotThatMoves_aCommentGetsItsOwn_andPinsComeOff() {
        admin().upload("/api/items/" + screen + "/screen-html", List.of(new Part("file", "index.html", "<p id=find>x</p>".getBytes(StandardCharsets.UTF_8))));
        TestResponse made = admin().post("/api/projects/" + p + "/batch", Map.of("creates", List.of(
                Map.of("type", "BIZ_REQ", "values", Map.of("name", "조회 버튼을 옮겨 주세요", "biz", biz, "ownerItem", screen)))));
        long request = made.json().path("createdIds").get(0).asLong();
        String pins = "/api/items/" + screen + "/screen-pins";
        Map<String, Object> spot = Map.of("version", 1, "page", "index.html", "selector", "#find", "fx", 0.5, "fy", 0.5, "x", 100, "y", 200);
        assertThat(admin().put(pins + "/items/" + request, spot).status()).isEqualTo(200);
        TestResponse moved = admin().put(pins + "/items/" + request, Map.of("version", 1, "page", "index.html", "x", 300, "y", 40));
        assertThat(moved.json().path("selector").isNull()).as("a spot without an element is its coordinates").isTrue();
        TestResponse comment = admin().post(pins + "/comments", Map.of("spot", spot, "body", "이 버튼 글자가 작습니다"));
        assertThat(comment.json().path("thread").path("comments").get(0).path("body").asString()).isEqualTo("이 버튼 글자가 작습니다");

        var list = admin().get(pins).json();
        assertThat(list.size()).isEqualTo(2);
        assertThat(list.get(0).path("itemType").asString()).isEqualTo("BIZ_REQ");
        assertThat(list.get(0).path("x").asDouble()).isEqualTo(300);
        assertThat(list.get(1).path("threadId").asLong()).isEqualTo(comment.json().path("thread").path("id").asLong());
        assertThat(admin().get("/api/items/" + screen + "/comments").json().size()).as("the thread is the screen's").isEqualTo(1);

        assertThat(user(Role.BA).put(pins + "/items/" + request, spot).status()).isEqualTo(403);
        assertThat(admin().put(pins + "/items/" + request, Map.of("version", 1, "page", "../x.html", "x", 1, "y", 1)).status()).isEqualTo(400);
        assertThat(admin().put(pins + "/items/" + request, Map.of("version", 9, "page", "index.html", "x", 1, "y", 1)).status()).isEqualTo(404);
        assertThat(admin().delete("/api/screen-pins/" + list.get(0).path("id").asLong(), null).status()).isEqualTo(200);
        assertThat(admin().get(pins).json().size()).isEqualTo(1);
    }

    private long create(String type) {
        TestResponse made = admin().post("/api/projects/" + p + "/batch",
                Map.of("creates", List.of(Map.of("type", type, "values", Map.of("name", type + " 하나", "biz", biz)))));
        assertThat(made.json().path("rejected")).as(made.json().toString()).isEmpty();
        return made.json().path("createdIds").get(0).asLong();
    }

    private static byte[] zip(Map<String, String> files, Charset names) throws IOException {
        var out = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(out, names)) {
            for (var f : files.entrySet()) {
                zip.putNextEntry(new ZipEntry(f.getKey()));
                zip.write(f.getValue().getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
        }
        return out.toByteArray();
    }
}
