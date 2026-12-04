package req.mcp;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * AI 연결 (MCP) over /mcp: a person's token signs in as them and nothing else does, the protocol answers as Streamable
 * HTTP's stateless form, and every tool goes through the screens' rules (permissions, 작성완료, versions).
 */
class McpTest extends IntegrationTest {

    @Autowired ProjectService projects;
    @Autowired McpSettings settings;

    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
    private long p;
    private long bizId;
    private String bizCode;

    record Res(int status, JsonNode json, HttpResponse<String> raw) {
        /** A tools/call's text, parsed when it is JSON. */
        String text() {
            return json.path("result").path("content").path(0).path("text").asString();
        }

        boolean isError() {
            return json.path("result").path("isError").asBoolean();
        }
    }

    @BeforeEach
    void setUp() {
        p = projects.createProject("M" + UUID.randomUUID().toString().substring(0, 8), "AI 연결", null);
        bizCode = "MG" + UUID.randomUUID().toString().substring(0, 4);
        bizId = projects.createBiz(p, bizCode, "증거금").id();
    }

    /** A new user with the role, assigned to this test's 업무, signed in on the web. */
    private TestSession member(Role role) {
        TestSession s = user(role);
        projects.assignBiz(s.get("/api/auth/me").json().path("id").asLong(), java.util.Set.of(bizId));
        return s;
    }

    @AfterEach
    void on() {
        settings.enabled(true);
    }

    private String token(TestSession s) {
        var r = s.post("/api/mcp/tokens", Map.of("name", "테스트 노트북"));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        String t = r.json().path("token").asString();
        assertThat(t).startsWith("req_");
        return t;
    }

    private Res post(String token, Object body, Map<String, String> headers) {
        try {
            var b = HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/mcp")).timeout(Duration.ofMinutes(1))
                    .header("Content-Type", "application/json").header("Accept", "application/json, text/event-stream")
                    .POST(HttpRequest.BodyPublishers.ofString(body instanceof String s ? s : jsonMapper.writeValueAsString(body)));
            if (token != null) b.header("Authorization", "Bearer " + token);
            headers.forEach(b::header);
            HttpResponse<String> res = http.send(b.build(), HttpResponse.BodyHandlers.ofString());
            JsonNode node = res.body().isEmpty() ? jsonMapper.missingNode() : jsonMapper.readTree(res.body());
            return new Res(res.statusCode(), node, res);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private Res rpc(String token, String method, Object params) {
        var m = new LinkedHashMap<String, Object>();
        m.put("jsonrpc", "2.0");
        m.put("id", 7);
        m.put("method", method);
        if (params != null) m.put("params", params);
        return post(token, m, Map.of());
    }

    private Res call(String token, String tool, Map<String, Object> args) {
        Res r = rpc(token, "tools/call", Map.of("name", tool, "arguments", args));
        assertThat(r.status()).isEqualTo(200);
        return r;
    }

    private JsonNode ok(Res r) {
        assertThat(r.isError()).as(r.text()).isFalse();
        return jsonMapper.readTree(r.text());
    }

    @Test
    void anAiReadsAPptsSlidesAsTextWithTheirBoxes_andLooksAtASlidesPicture() throws Exception {
        TestSession ba = member(Role.BA);
        var up = ba.upload("/api/projects/" + p + "/decks", List.of(new TestSession.Part("bizId", null, String.valueOf(bizId).getBytes(StandardCharsets.UTF_8)),
                new TestSession.Part("file", "주문 기획.pptx", req.deck.SamplePptx.twoSlides(""))));
        assertThat(up.status()).as(up.json().toString()).isEqualTo(200);
        long deck = up.json().path("id").asLong();
        for (int i = 0; i < 300 && ba.get("/api/decks/" + deck).json().path("slides").valueStream()
                .anyMatch(s -> s.path("state").asString().equals("DRAWING")); i++) {
            Thread.sleep(100);
        }
        String token = token(ba);

        JsonNode list = ok(call(token, "list_decks", Map.of("projectId", p, "biz", bizCode)));
        assertThat(list.path("decks").path(0).path("deckId").asLong()).isEqualTo(deck);
        assertThat(list.path("decks").path(0).path("biz").path("code").asString()).isEqualTo(bizCode);

        JsonNode read = ok(call(token, "read_deck", Map.of("deckId", deck)));
        assertThat(read.path("deck").path("slideSize").path("width").asInt()).isEqualTo(720);
        JsonNode first = read.path("slides").path(0);
        assertThat(first.path("title").asString()).isEqualTo("주문 가능 수량 조회");
        assertThat(first.path("text").asString()).contains("항목 | 설명");
        assertThat(first.path("notes").asString()).isEqualTo("증거금률은 업무 규칙을 따른다");
        assertThat(first.path("boxes").path(1).path("x").asDouble()).isEqualTo(40.0);
        assertThat(read.has("nextFrom")).isFalse();
        assertThat(ok(call(token, "read_deck", Map.of("deckId", deck, "from", 2))).path("slides").path(0).path("no").asInt()).isEqualTo(2);

        Res image = call(token, "get_slide_image", Map.of("deckId", deck, "no", 1));
        assertThat(image.isError()).as(image.text()).isFalse();
        JsonNode picture = image.json().path("result").path("content").path(1);
        assertThat(picture.path("type").asString()).isEqualTo("image");
        assertThat(picture.path("mimeType").asString()).isEqualTo("image/png");
        assertThat(java.util.Base64.getDecoder().decode(picture.path("data").asString())).startsWith((byte) 0x89, (byte) 'P', (byte) 'N', (byte) 'G');
        assertThat(call(token, "get_slide_image", Map.of("deckId", deck, "no", 9)).isError()).isTrue();
    }

    @Test
    void anAiReadsAnExcelSheetAsTabSeparatedRows_withItsFormulasNotesAndMerges() throws Exception {
        TestSession ba = member(Role.BA);
        var up = ba.upload("/api/projects/" + p + "/decks", List.of(new TestSession.Part("bizId", null, String.valueOf(bizId).getBytes(StandardCharsets.UTF_8)),
                new TestSession.Part("file", "예외사항.xlsx", req.deck.SampleXlsx.exceptions())));
        assertThat(up.status()).as(up.json().toString()).isEqualTo(200);
        long deck = up.json().path("id").asLong();
        String token = token(ba);

        JsonNode list = ok(call(token, "list_decks", Map.of("projectId", p)));
        JsonNode mine = list.path("decks").valueStream().filter(d -> d.path("deckId").asLong() == deck).findFirst().orElseThrow();
        assertThat(mine.path("kind").asString()).isEqualTo("엑셀");
        assertThat(mine.path("sheets").asInt()).isEqualTo(2);
        JsonNode deckRead = ok(call(token, "read_deck", Map.of("deckId", deck)));
        assertThat(deckRead.path("sheets").valueStream().map(s -> s.path("name").asString())).containsExactly("예외사항", "메모");

        JsonNode sheet = ok(call(token, "read_sheet", Map.of("deckId", deck, "sheet", "예외사항")));
        assertThat(sheet.path("text").asString()).isEqualTo(String.join("\n",
                "행\tA\tB\tC\tD", "1\t주문 예외사항", "2\t구분\t증거금률\t처리", "3\t미수 계좌\t0.4\t주문 거부\\n안내 팝업\t내부용", "4\t신용 계좌\t0.8"));
        assertThat(sheet.path("formulas").path("B4").asString()).isEqualTo("=B3*2");
        assertThat(sheet.path("notes").path("A3").asString()).isEqualTo("미수 동결 계좌 포함");
        assertThat(sheet.path("merges").path(0).asString()).isEqualTo("A1:C1");
        assertThat(sheet.path("hiddenColumns").path(0).asString()).isEqualTo("D");
        assertThat(sheet.has("nextFrom")).isFalse();
        assertThat(ok(call(token, "read_sheet", Map.of("deckId", deck, "from", 4))).path("text").asString()).endsWith("\n4\t신용 계좌\t0.8");
        assertThat(ok(call(token, "read_sheet", Map.of("deckId", deck, "sheet", 2))).path("sheet").path("hidden").asBoolean()).isTrue();
        assertThat(call(token, "read_sheet", Map.of("deckId", deck, "sheet", "없는 시트")).isError()).isTrue();
    }

    private long screen(String token, String name) {
        return ok(call(token, "create_item", Map.of("projectId", p, "type", "화면", "values", Map.of("name", name, "업무", bizCode)))).path("id").asLong();
    }

    // ---- who may call

    @Test
    void onlyALiveTokenOfAnActiveUserSignsIn_neverTheSessionCookie() {
        assertThat(rpc(null, "ping", null).status()).isEqualTo(401);
        Res bad = rpc("req_notatoken", "ping", null);
        assertThat(bad.status()).isEqualTo(401);
        assertThat(bad.raw().headers().firstValue("WWW-Authenticate").orElse("")).startsWith("Bearer");
        assertThat(bad.json().path("error").path("message").asString()).contains("AI 연결");

        // signed in on the web, but no bearer token: the cookie does not count, and no CSRF header is asked of a token
        TestSession web = member(Role.BA);
        String cookie = web.cookieValues().entrySet().stream().map(e -> e.getKey() + "=" + e.getValue()).reduce((x, y) -> x + "; " + y).orElse("");
        assertThat(post(null, Map.of("jsonrpc", "2.0", "id", 1, "method", "ping"), Map.of("Cookie", cookie)).status()).isEqualTo(401);

        String token = token(web);
        assertThat(rpc(token, "ping", null).status()).isEqualTo(200);
        long tokenId = web.get("/api/mcp/tokens").json().path("tokens").path(0).path("id").asLong();
        assertThat(jdbc.sql("select last_used_at is not null from mcp_token where id = ?").param(tokenId).query(Boolean.class).single()).isTrue();
        assertThat(jdbc.sql("select token_hash from mcp_token where id = ?").param(tokenId).query(String.class).single())
                .as("only the hash is kept").isEqualTo(McpTokenService.hash(token)).doesNotContain(token);

        // revoked
        assertThat(web.delete("/api/mcp/tokens/" + tokenId, Map.of()).status()).isEqualTo(200);
        assertThat(rpc(token, "ping", null).status()).isEqualTo(401);
        assertThat(web.get("/api/mcp/tokens").json().path("tokens").size()).isZero();

        // its user deactivated
        String second = token(web);
        assertThat(rpc(second, "ping", null).status()).isEqualTo(200);
        long userId = web.get("/api/auth/me").json().path("id").asLong();
        assertThat(admin().patch("/api/admin/users/" + userId, Map.of("active", false)).status()).isEqualTo(200);
        assertThat(rpc(second, "ping", null).status()).isEqualTo(401);
    }

    @Test
    void aPersonRemovesOnlyTheirOwnTokens_andAWebPageElsewhereIsRefused() {
        TestSession a = member(Role.BA);
        TestSession b = member(Role.DEV);
        String ta = token(a);
        long id = a.get("/api/mcp/tokens").json().path("tokens").path(0).path("id").asLong();
        assertThat(b.delete("/api/mcp/tokens/" + id, Map.of()).status()).isEqualTo(404);
        assertThat(rpc(ta, "ping", null).status()).isEqualTo(200);
        assertThat(a.post("/api/mcp/tokens", Map.of("name", " ")).status()).isEqualTo(400);

        Map<String, Object> ping = Map.of("jsonrpc", "2.0", "id", 1, "method", "ping");
        assertThat(post(ta, ping, Map.of("Origin", "http://evil.example")).status()).isEqualTo(403);
        assertThat(post(ta, ping, Map.of("Origin", "http://localhost:" + port)).status()).isEqualTo(200);
    }

    @Test
    void anAdminTurnsItOff_andTheTokensWaitTillItIsOn() {
        TestSession s = member(Role.BA);
        String token = token(s);
        settings.enabled(false);
        assertThat(rpc(token, "ping", null).status()).isEqualTo(403);
        assertThat(s.get("/api/mcp/tokens").json().path("enabled").asBoolean()).isFalse();
        var made = s.post("/api/mcp/tokens", Map.of("name", "또 하나"));
        assertThat(made.status()).isEqualTo(403);
        assertThat(made.json().path("message").asString()).isEqualTo(McpSettings.OFF);
        settings.enabled(true);
        assertThat(rpc(token, "ping", null).status()).isEqualTo(200);
    }

    // ---- the protocol

    @Test
    void initializeNegotiatesTheVersion_andTheTransportIsStateless() {
        String token = token(admin());
        Res init = rpc(token, "initialize", Map.of("protocolVersion", "2025-06-18", "capabilities", Map.of(),
                "clientInfo", Map.of("name", "test", "version", "1")));
        assertThat(init.status()).isEqualTo(200);
        assertThat(init.raw().headers().firstValue("Content-Type").orElse("")).startsWith("application/json");
        assertThat(init.raw().headers().firstValue("Mcp-Session-Id")).isEmpty();
        assertThat(init.json().path("id").asInt()).isEqualTo(7);
        assertThat(init.json().path("result").path("protocolVersion").asString()).isEqualTo("2025-06-18");
        assertThat(init.json().path("result").path("capabilities").has("tools")).isTrue();
        assertThat(init.json().path("result").path("serverInfo").path("name").asString()).isEqualTo("req");
        assertThat(rpc(token, "initialize", Map.of("protocolVersion", "2025-03-26")).json().path("result").path("protocolVersion").asString())
                .isEqualTo("2025-03-26");
        assertThat(rpc(token, "initialize", Map.of("protocolVersion", "2024-01-01")).json().path("result").path("protocolVersion").asString())
                .isEqualTo(McpController.VERSIONS.getFirst());

        Res note = post(token, Map.of("jsonrpc", "2.0", "method", "notifications/initialized"), Map.of());
        assertThat(note.status()).isEqualTo(202);
        assertThat(note.raw().body()).isEmpty();

        Res unknown = rpc(token, "resources/list", Map.of());
        assertThat(unknown.json().path("error").path("code").asInt()).isEqualTo(-32601);
        assertThat(rpc(token, "ping", null).json().path("result").isObject()).isTrue();
        assertThat(post(token, "{not json", Map.of()).json().path("error").path("code").asInt()).isEqualTo(-32700);
        assertThat(post(token, Map.of("jsonrpc", "2.0", "id", 1, "method", "ping"), Map.of("MCP-Protocol-Version", "1999-01-01")).status())
                .isEqualTo(400);
        assertThat(rpc(token, "tools/call", Map.of("name", "no_such_tool", "arguments", Map.of())).json().path("error").path("code").asInt())
                .isEqualTo(-32602);
        assertThat(post(token, "[" + "{\"jsonrpc\":\"2.0\",\"method\":\"ping\"},".repeat(1) + "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"ping\"}]", Map.of())
                .json().path(0).path("id").asInt()).as("a batch answers its requests").isEqualTo(2);
        assertThat(post(token, "\"" + "x".repeat(McpController.MAX_BODY) + "\"", Map.of()).status()).isEqualTo(413);

        try {
            HttpResponse<String> get = http.send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/mcp"))
                    .header("Authorization", "Bearer " + token).header("Accept", "text/event-stream").GET().build(), HttpResponse.BodyHandlers.ofString());
            assertThat(get.statusCode()).isEqualTo(405);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void toolsListNamesEveryToolWithItsSchema() {
        String token = token(admin());
        JsonNode tools = rpc(token, "tools/list", Map.of()).json().path("result").path("tools");
        List<String> names = new java.util.ArrayList<>();
        tools.forEach(t -> names.add(t.path("name").asString()));
        assertThat(names).containsExactly("get_context", "describe_type", "search", "list_items", "get_item", "get_links", "get_spec",
                "get_comments", "create_item", "update_item", "change_status", "delete_item", "link_items", "unlink_items", "add_comment",
                "get_screen", "upload_screen_html", "pin_on_screen", "unpin_screen", "diff_screen_html", "list_decks", "read_deck",
                "get_slide_image", "read_sheet");
        tools.forEach(t -> {
            assertThat(t.path("description").asString()).isNotBlank();
            assertThat(t.path("inputSchema").path("type").asString()).isEqualTo("object");
        });
        assertThat(tools.path(0).path("annotations").path("readOnlyHint").asBoolean()).isTrue();
    }

    // ---- reading and writing

    @Test
    void aReadAndAWrite_asTheTokensUser_markedAsMadeThroughAi() {
        TestSession ba = member(Role.BA);
        long baId = ba.get("/api/auth/me").json().path("id").asLong();
        String token = token(ba);

        JsonNode context = ok(call(token, "get_context", Map.of("projectId", p)));
        assertThat(context.path("me").path("role").asString()).isEqualTo("BA");
        assertThat(context.path("project").path("biz").path(0).path("code").asString()).isEqualTo(bizCode);

        long s = screen(token, "전표입력");
        JsonNode item = ok(call(token, "get_item", Map.of("itemId", s)));
        assertThat(item.path("name").asString()).isEqualTo("전표입력");
        assertThat(item.path("status").asString()).isEqualTo("작성중");
        assertThat(item.path("youMayEdit").asBoolean()).isTrue();
        long version = item.path("version").asLong();

        JsonNode updated = ok(call(token, "update_item", Map.of("itemId", s, "version", version, "values", Map.of("이름", "전표 입력", "screen_type", "조회"))));
        assertThat(updated.path("version").asLong()).isGreaterThan(version);

        JsonNode byCode = ok(call(token, "get_item", Map.of("code", item.path("code").asString(), "projectId", p, "history", true)));
        assertThat(byCode.path("name").asString()).isEqualTo("전표 입력");
        assertThat(byCode.path("history").path(0).path("cause").asString()).isEqualTo("AI");

        JsonNode list = ok(call(token, "list_items", Map.of("projectId", p, "type", "SCREEN", "query", "전표", "fields", List.of("screen_type"))));
        assertThat(list.path("total").asInt()).isEqualTo(1);
        assertThat(list.path("rows").path(0).path("fields").path("screen_type").asString()).isEqualTo("조회");

        List<Map<String, Object>> rows = jdbc.sql("select changed_by, cause from item_history where item_id = ? order by id").param(s)
                .query((rs, n) -> Map.<String, Object>of("by", rs.getLong(1), "cause", String.valueOf(rs.getString(2)))).list();
        assertThat(rows).isNotEmpty().allSatisfy(r -> {
            assertThat(r.get("by")).isEqualTo(baId);
            assertThat(r.get("cause")).isEqualTo(McpTools.CAUSE);
        });

        long ba2 = ok(call(token, "create_item", Map.of("projectId", p, "type", "BA_REQ", "values", Map.of("name", "증거금 조회", "biz", bizCode)))).path("id").asLong();
        JsonNode link = ok(call(token, "link_items", Map.of("linkType", "REQ_ITEM", "fromId", s, "toId", ba2)));
        assertThat(link.path("fromId").asLong()).as("the ends come in either order").isEqualTo(ba2);
        JsonNode links = ok(call(token, "get_links", Map.of("itemId", s, "trace", true)));
        assertThat(links.path("links").path(0).path("other").path("id").asLong()).isEqualTo(ba2);
        assertThat(links.path("upstream").path(0).path("id").asLong()).isEqualTo(ba2);

        JsonNode thread = ok(call(token, "add_comment", Map.of("itemId", s, "body", "화면유형을 확인해 주세요.", "field", "화면유형")));
        JsonNode threads = ok(call(token, "get_comments", Map.of("itemId", s)));
        assertThat(threads.path("threads").path(0).path("threadId").asLong()).isEqualTo(thread.path("threadId").asLong());
        assertThat(threads.path("threads").path(0).path("comments").path(0).path("body").asString()).isEqualTo("화면유형을 확인해 주세요.");
        assertThat(ok(call(token, "search", Map.of("projectId", p, "query", "전표"))).path("items").path(0).path("id").asLong()).isEqualTo(s);
    }

    @Test
    void anAiReadsAScreensHtml_writesAndPinsItsSpecs_thenWritesTheNextVersionAndComparesThem() {
        String token = token(member(Role.BA));
        long s = screen(token, "MY자산 통합 조회");
        String code = ok(call(token, "get_item", Map.of("itemId", s))).path("code").asString();
        assertThat(ok(call(token, "get_screen", Map.of("itemId", s))).path("note").asString()).contains("upload_screen_html");

        String v1 = "<!doctype html>\n<title>조회</title>\n<input id=\"acct\">\n<button id=\"f8\">조회</button>\n";
        JsonNode up = ok(call(token, "upload_screen_html", Map.of("itemId", s, "html", v1)));
        assertThat(up.path("version").asInt()).isEqualTo(1);
        assertThat(up.path("entry").asString()).isEqualTo("index.html");
        assertThat(ok(call(token, "get_screen", Map.of("code", code, "projectId", p))).path("shown").path("source").asString()).isEqualTo(v1);

        long spec = ok(call(token, "create_item", Map.of("projectId", p, "type", "BA_REQ",
                "values", Map.of("name", "계좌번호로 조회", "biz", bizCode, "소속", code)))).path("id").asLong();
        assertThat(ok(call(token, "get_item", Map.of("itemId", spec))).path("belongsTo").path("to").path("id").asLong()).isEqualTo(s);
        assertThat(ok(call(token, "pin_on_screen", Map.of("itemId", s, "selector", "#acct", "targetId", spec))).path("no").asInt()).isEqualTo(1);
        ok(call(token, "pin_on_screen", Map.of("itemId", s, "selector", "#f8", "comment", "F8 키로도 조회되나요?")));

        JsonNode around = ok(call(token, "get_screen", Map.of("itemId", s, "source", false)));
        assertThat(around.path("specs").path(0).path("id").asLong()).isEqualTo(spec);
        assertThat(around.path("pins").path(0).path("selector").asString()).isEqualTo("#acct");
        assertThat(around.path("pins").path(0).path("item").path("kind").asString()).isEqualTo("명세");
        assertThat(around.path("pins").path(1).path("comment").path("first").asString()).contains("F8 키로도 조회되나요?");
        assertThat(around.path("openComments").path(0).path("pinNo").asInt()).isEqualTo(2);
        assertThat(around.path("shown").has("source")).isFalse();

        String v2 = v1.replace("<button id=\"f8\">조회</button>", "<button id=\"f8\" title=\"F8\">조회</button>\n<p id=\"msg\"></p>");
        JsonNode second = ok(call(token, "upload_screen_html", Map.of("itemId", s,
                "files", List.of(Map.of("path", "index.html", "content", v2), Map.of("path", "app.css", "content", "p { margin: 0 }")))));
        assertThat(second.path("version").asInt()).isEqualTo(2);
        JsonNode diff = ok(call(token, "diff_screen_html", Map.of("itemId", s, "from", 1, "to", 2)));
        assertThat(diff.path("added").asInt()).isEqualTo(2);
        assertThat(diff.path("removed").asInt()).isEqualTo(1);
        assertThat(diff.path("diff").asString()).contains("-<button id=\"f8\">조회</button>", "+<p id=\"msg\"></p>");
        assertThat(ok(call(token, "get_screen", Map.of("itemId", s, "path", "app.css"))).path("shown").path("source").asString()).isEqualTo("p { margin: 0 }");

        Res refused = call(token(user(Role.BUSINESS)), "upload_screen_html", Map.of("itemId", s, "html", "<p>x</p>"));
        assertThat(refused.isError()).as("a 현업 outside the 업무 does not write its 화면").isTrue();
        ok(call(token(member(Role.BUSINESS)), "upload_screen_html", Map.of("itemId", s, "html", v2)));
    }

    @Test
    void aWriteTheUserMayNotMakeIsRefusedWithTheScreensReason() {
        String admin = token(admin());
        long s = screen(admin, "증거금 화면");
        long version = ok(call(admin, "get_item", Map.of("itemId", s))).path("version").asLong();

        String viewer = token(user(Role.VIEWER));
        Res created = call(viewer, "create_item", Map.of("projectId", p, "type", "SCREEN", "values", Map.of("name", "몰래", "biz", bizCode)));
        assertThat(created.isError()).isTrue();
        assertThat(created.text()).contains("FORBIDDEN");
        assertThat(jdbc.sql("select count(*) from item where project_id = ? and name = '몰래'").param(p).query(Integer.class).single()).isZero();

        String dev = token(user(Role.DEV)); // assigned to no 업무 of this project
        Res edited = call(dev, "update_item", Map.of("itemId", s, "version", version, "values", Map.of("name", "바꿈")));
        assertThat(edited.isError()).isTrue();
        assertThat(edited.text()).contains("FORBIDDEN");
        assertThat(ok(call(dev, "get_item", Map.of("itemId", s))).path("name").asString()).as("reading is open to everyone").isEqualTo("증거금 화면");
    }

    @Test
    void doneNeedsEveryRequiredField_andLeavingItAReason() {
        String token = token(admin());
        long s = screen(token, "전표입력");
        long v = ok(call(token, "get_item", Map.of("itemId", s))).path("version").asLong();

        Res blank = call(token, "change_status", Map.of("itemId", s, "version", v, "status", "작성완료"));
        assertThat(blank.isError()).isTrue();
        assertThat(blank.text()).contains("필수 칸이 비어 있습니다").contains("BLANK_REQUIRED");

        v = ok(call(token, "update_item", Map.of("itemId", s, "version", v, "values", Map.of("screen_type", "조회", "content", "전표를 넣습니다")))).path("version").asLong();
        v = ok(call(token, "change_status", Map.of("itemId", s, "version", v, "status", "작성완료"))).path("version").asLong();

        Res noReason = call(token, "change_status", Map.of("itemId", s, "version", v, "status", "검토중"));
        assertThat(noReason.isError()).isTrue();
        assertThat(noReason.text()).contains("사유가 필요합니다").contains("reason");
        JsonNode back = ok(call(token, "change_status", Map.of("itemId", s, "version", v, "status", "검토중", "reason", "화면유형이 바뀝니다")));
        assertThat(back.path("status").asString()).isEqualTo("검토중");
        assertThat(jdbc.sql("select c.body from comment c join comment_thread t on t.id = c.thread_id where t.item_id = ?").param(s).query(String.class).list())
                .containsExactly("작성완료 해제: 화면유형이 바뀝니다");

        long req = ok(call(token, "create_item", Map.of("projectId", p, "type", "BIZ_REQ", "values", Map.of("name", "요구", "biz", bizCode)))).path("id").asLong();
        Res cell = call(token, "change_status", Map.of("itemId", req, "status", "제출"));
        assertThat(cell.isError()).as("a 현업 요구사항 moves by its 진행 actions").isTrue();
        assertThat(cell.text()).contains("SUBMIT");
    }

    @Test
    void aWriteOnAVersionSomeoneElseChangedSinceWritesNothing() {
        String token = token(admin());
        long s = screen(token, "전표입력");
        long v = ok(call(token, "get_item", Map.of("itemId", s))).path("version").asLong();
        ok(call(token, "update_item", Map.of("itemId", s, "version", v, "values", Map.of("name", "다른 사람이 고침"))));

        Res stale = call(token, "update_item", Map.of("itemId", s, "version", v, "values", Map.of("name", "옛 판에서 고침")));
        assertThat(stale.isError()).isTrue();
        assertThat(stale.text()).contains("그 사이에 이 항목이 바뀌었습니다").contains("STALE");
        assertThat(ok(call(token, "get_item", Map.of("itemId", s))).path("name").asString()).isEqualTo("다른 사람이 고침");
        assertThat(call(token, "delete_item", Map.of("itemId", s, "version", v)).isError()).isTrue();
    }
}
