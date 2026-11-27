package req.attachment;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.test.context.TestPropertySource;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestWs;
import tools.jackson.databind.JsonNode;

/** Attachments end to end over REST and the socket, with the size limit at 1KB so the 413 is cheap to reach. */
@TestPropertySource(properties = "req.attachments.max-size=1KB")
class AttachmentServiceTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(5);
    /** A 1x1 PNG. */
    private static final byte[] PNG = HexFormat.of().parseHex(
            "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f0005000201"
                    + "e5272ade0000000049454e44ae426082");

    @Autowired ItemService items;
    @Autowired UserDirectory directory;
    @Autowired BlobStore blobs;
    @Autowired BlobGc gc;

    private final List<TestWs> sockets = new ArrayList<>();
    private UserPrincipal admin;
    private long p;
    private String bizCode;
    private long bizId;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        bizCode = "F" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        jdbc.sql("""
                insert into biz (project_id, code, name, sort_key)
                values (?, ?, ?, lpad((select count(*) + 1 from biz where project_id = ?)::text, 8, '0'))""")
                .param(p).param(bizCode).param(bizCode).param(p).update();
        bizId = jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(bizCode).query(Long.class).single();
    }

    @AfterEach
    void closeSockets() {
        sockets.forEach(TestWs::close);
    }

    // ---- helpers

    private long create(UserPrincipal u, ItemType type, Long parent) {
        Map<String, Object> values = new HashMap<>();
        values.put("name", "첨부 대상");
        if (parent == null && type != ItemType.GOAL && u.role() != Role.BUSINESS) values.put("biz", bizId);
        BatchResult r = items.apply(u, p, new Batch(List.of(new NewItem(type, parent, null, values)), List.of(), List.of(), List.of(),
                List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private long screen() {
        return create(admin, ItemType.SCREEN, null);
    }

    private void deleteItem(long id) {
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of())).rejected()).isEmpty();
    }

    private void restoreItem(long id) {
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(), List.of(), List.of(id), List.of())).rejected()).isEmpty();
    }

    private static byte[] unique(String text) {
        return (text + " " + UUID.randomUUID()).getBytes(StandardCharsets.UTF_8);
    }

    private static String sha(byte[] b) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(b));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private JsonNode attach(TestSession s, long itemId, String name, byte[] bytes) {
        TestResponse r = s.upload("/api/items/" + itemId + "/attachments", "file", name, bytes);
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    private JsonNode list(TestSession s, long itemId) {
        TestResponse r = s.get("/api/items/" + itemId + "/attachments");
        assertThat(r.status()).isEqualTo(200);
        return r.json();
    }

    private JsonNode history(TestSession s, long itemId) {
        TestResponse r = s.get("/api/items/" + itemId + "/history");
        assertThat(r.status()).isEqualTo(200);
        return r.json();
    }

    private static List<JsonNode> attachmentRows(JsonNode history) {
        List<JsonNode> out = new ArrayList<>();
        for (JsonNode h : history) if ("attachments".equals(h.path("field").asString())) out.add(h);
        return out;
    }

    private long blobRows(String sha) {
        return jdbc.sql("select count(*) from blob_file where sha256 = ?").param(sha).query(Long.class).single();
    }

    private long filesNamed(String sha) throws Exception {
        try (Stream<Path> s = Files.walk(blobs.path(sha).getParent().getParent().getParent())) {
            return s.filter(f -> f.getFileName().toString().equals(sha)).count();
        }
    }

    private JsonNode threadWithComment(TestSession s, long itemId, String body) {
        var m = new HashMap<String, Object>();
        m.put("field", null);
        m.put("body", body);
        TestResponse r = s.post("/api/items/" + itemId + "/comments", m);
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    private TestWs open(TestSession s) {
        TestWs ws = s.ws();
        sockets.add(ws);
        ws.send(Map.of("t", "hello", "build", "dev"));
        ws.poll("hello", WAIT);
        return ws;
    }

    private static void sub(TestWs ws, long project, ItemType type, Long parent) {
        var m = new LinkedHashMap<String, Object>();
        m.put("t", "sub");
        m.put("project", project);
        m.put("type", type.name());
        m.put("parent", parent);
        ws.send(m);
        ws.send(Map.of("t", "ping"));
        ws.poll("pong", WAIT);
    }

    // ---- storage

    @Test
    void sameContentStoredOnce() throws Exception {
        TestSession ba = user(Role.BA, bizCode);
        long a = screen();
        long b = screen();
        byte[] bytes = unique("같은 내용");
        JsonNode first = attach(ba, a, "a.txt", bytes);
        JsonNode second = attach(ba, b, "b.txt", bytes);
        assertThat(first.path("id").asLong()).isNotEqualTo(second.path("id").asLong());
        String sha = sha(bytes);
        assertThat(jdbc.sql("select count(*) from attachment where sha256 = ?").param(sha).query(Long.class).single()).isEqualTo(2);
        assertThat(blobRows(sha)).isEqualTo(1);
        assertThat(filesNamed(sha)).isEqualTo(1);
        assertThat(Files.readAllBytes(blobs.path(sha))).isEqualTo(bytes);
        assertThat(first.path("size").asLong()).isEqualTo(bytes.length);
        assertThat(first.path("fileName").asString()).isEqualTo("a.txt");
    }

    @Test
    void koreanFileNameHeader() {
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        byte[] pdf = unique("%PDF-1.4");
        long att = attach(ba, id, "화면 설명서.pdf", pdf).path("id").asLong();
        TestResponse r = user(Role.VIEWER).get("/api/attachments/" + att);
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.header("Content-Type")).isEqualTo("application/pdf");
        String cd = r.header("Content-Disposition");
        assertThat(cd).startsWith("inline");
        assertThat(cd).contains("filename*=UTF-8''%ED%99%94%EB%A9%B4%20%EC%84%A4%EB%AA%85%EC%84%9C.pdf");
        assertThat(r.header("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(r.body()).isEqualTo(pdf);
    }

    @Test
    void imagesInlineWithTheirTypeAndCacheHeaders() {
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        long att = attach(ba, id, "스크린샷.png", PNG).path("id").asLong();
        TestResponse r = ba.get("/api/attachments/" + att);
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.header("Content-Type")).isEqualTo("image/png");
        assertThat(r.header("Content-Disposition")).startsWith("inline");
        assertThat(r.header("Cache-Control")).isEqualTo("private, max-age=86400");
        assertThat(r.header("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(r.body()).isEqualTo(PNG);
    }

    @Test
    void svgIsDownloadedNotInline() {
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        JsonNode a = attach(ba, id, "a.svg", unique("<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>"));
        assertThat(a.path("contentType").asString()).isEqualTo("application/octet-stream");
        TestResponse r = ba.get("/api/attachments/" + a.path("id").asLong());
        assertThat(r.header("Content-Type")).isEqualTo("application/octet-stream");
        assertThat(r.header("Content-Disposition")).startsWith("attachment");
        assertThat(r.header("X-Content-Type-Options")).isEqualTo("nosniff");
    }

    @Test
    void declaredTypeIsIgnoredAndNamesAreCleaned() {
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        // TestSession declares application/octet-stream for every part; the type comes from the name alone
        JsonNode png = attach(ba, id, "../../화면.png", PNG);
        assertThat(png.path("contentType").asString()).isEqualTo("image/png");
        assertThat(png.path("fileName").asString()).isEqualTo("화면.png");
        JsonNode html = attach(ba, id, "page.html", unique("<html>"));
        assertThat(html.path("contentType").asString()).isEqualTo("application/octet-stream");
        assertThat(ba.get("/api/attachments/" + html.path("id").asLong()).header("Content-Disposition")).startsWith("attachment");
    }

    @Test
    void tooLargeIs413() {
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        TestResponse r = ba.upload("/api/items/" + id + "/attachments", "file", "큰 파일.bin", new byte[2048]);
        assertThat(r.status()).isEqualTo(413);
        assertThat(r.json().path("code").asString()).isEqualTo("FILE_TOO_LARGE");
        assertThat(r.json().path("message").asString()).isEqualTo("파일이 너무 큽니다. 1KB까지 올릴 수 있습니다.");
        assertThat(r.json().path("maxSize").asLong()).isEqualTo(1024);
        assertThat(list(ba, id).size()).isZero();
    }

    /** Far past the limit (more than Tomcat swallows by default): the client still reads the 413, not a reset. */
    @Test
    void farTooLargeStillAnswers413() {
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        TestResponse r = ba.upload("/api/items/" + id + "/attachments", "file", "아주 큰 파일.bin", new byte[6 * 1024 * 1024]);
        assertThat(r.status()).isEqualTo(413);
        assertThat(r.json().path("code").asString()).isEqualTo("FILE_TOO_LARGE");
    }

    @Test
    void metaTellsTheLimit() {
        assertThat(user(Role.VIEWER).get("/api/meta").json().path("maxAttachmentSize").asLong()).isEqualTo(1024);
    }

    // ---- remove, restore, history

    @Test
    void removeKeepsBlobAndWritesHistory() {
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        byte[] bytes = unique("지워도 남는 파일");
        JsonNode a = attach(ba, id, "화면 설명서.pdf", bytes);
        long att = a.path("id").asLong();
        assertThat(list(ba, id).size()).isEqualTo(1);
        List<JsonNode> added = attachmentRows(history(ba, id));
        assertThat(added).hasSize(1);
        assertThat(added.get(0).path("op").asString()).isEqualTo("UPDATE");
        assertThat(added.get(0).path("newValue").path("id").asLong()).isEqualTo(att);
        assertThat(added.get(0).path("newValue").path("fileName").asString()).isEqualTo("화면 설명서.pdf");
        assertThat(added.get(0).path("oldValue").isNull()).isTrue();

        TestResponse del = ba.delete("/api/attachments/" + att, null);
        assertThat(del.status()).isEqualTo(200);
        assertThat(list(ba, id).size()).isZero();
        assertThat(Files.exists(blobs.path(sha(bytes)))).isTrue();
        JsonNode removed = ba.get("/api/items/" + id + "/attachments?removed=true").json();
        assertThat(removed.size()).isEqualTo(1);
        assertThat(removed.get(0).path("removedAt").isNull()).isFalse();
        assertThat(ba.get("/api/attachments/" + att).status()).isEqualTo(200); // still opens from 삭제된 파일
        List<JsonNode> rows = attachmentRows(history(ba, id));
        assertThat(rows).hasSize(2);
        assertThat(rows.get(1).path("oldValue").path("fileName").asString()).isEqualTo("화면 설명서.pdf");
        assertThat(rows.get(1).path("newValue").isNull()).isTrue();
        // 되돌리기 is for item values only
        assertThat(ba.post("/api/history/" + rows.get(1).path("id").asLong() + "/restore", Map.of()).status()).isEqualTo(400);

        TestResponse back = ba.post("/api/attachments/" + att + "/restore", Map.of());
        assertThat(back.status()).isEqualTo(200);
        assertThat(back.json().path("removedAt").isNull()).isTrue();
        assertThat(list(ba, id).size()).isEqualTo(1);
        assertThat(ba.get("/api/items/" + id + "/attachments?removed=true").json().size()).isZero();
        List<JsonNode> after = attachmentRows(history(ba, id));
        assertThat(after).hasSize(3);
        assertThat(after.get(2).path("newValue").path("id").asLong()).isEqualTo(att);
        // the item itself did not change
        assertThat(ba.get("/api/items/" + id).json().path("version").asLong()).isEqualTo(1);
    }

    @Test
    void removeAndRestoreByUploaderEditorsAndAdminOnly() {
        TestSession uploader = user(Role.BUSINESS);
        UserPrincipal business = directory.principal(uploader.get("/api/auth/me").json().path("id").asLong());
        long req = create(business, ItemType.BIZ_REQ, null);
        long att = attach(uploader, req, "요청.txt", unique("요청")).path("id").asLong();

        TestSession outsider = user(Role.DEV, bizCode); // a DEV may not edit a BIZ_REQ
        assertThat(outsider.delete("/api/attachments/" + att, null).status()).isEqualTo(403);
        assertThat(outsider.delete("/api/attachments/" + att, null).json().path("code").asString()).isEqualTo("FORBIDDEN");
        assertThat(uploader.delete("/api/attachments/" + att, null).status()).isEqualTo(200);
        assertThat(outsider.post("/api/attachments/" + att + "/restore", Map.of()).status()).isEqualTo(403);
        assertThat(admin().post("/api/attachments/" + att + "/restore", Map.of()).status()).isEqualTo(200);

        long id = screen();
        long other = attach(user(Role.BA, bizCode), id, "다른.txt", unique("다른")).path("id").asLong();
        TestSession editor = user(Role.DEV, bizCode); // edits 화면 of the 업무
        assertThat(editor.delete("/api/attachments/" + other, null).status()).isEqualTo(200);
        assertThat(user(Role.VIEWER).post("/api/attachments/" + other + "/restore", Map.of()).status()).isEqualTo(403);
    }

    /** Spec §6.3: the files a 현업 attached are part of what they wrote. A BA neither adds to them nor takes them away. */
    @Test
    void aBaLeavesTheFilesOfAnothersBizReqAlone() {
        TestSession author = user(Role.BUSINESS);
        UserPrincipal business = directory.principal(author.get("/api/auth/me").json().path("id").asLong());
        BatchResult made = items.apply(business, p, new Batch(List.of(new NewItem(ItemType.BIZ_REQ, null, null,
                Map.of("name", "현업 요구", "biz", bizId))), List.of(), List.of(), List.of(), List.of()));
        assertThat(made.rejected()).isEmpty();
        long theirs = made.createdIds().get(0);
        long att = attach(author, theirs, "요청.txt", unique("요청")).path("id").asLong();

        TestSession ba = user(Role.BA, bizCode);
        TestResponse add = ba.upload("/api/items/" + theirs + "/attachments", "file", "BA.txt", unique("BA"));
        assertThat(add.status()).isEqualTo(403);
        assertThat(add.json().path("code").asString()).isEqualTo("FORBIDDEN");
        TestResponse remove = ba.delete("/api/attachments/" + att, null);
        assertThat(remove.status()).isEqualTo(403);
        assertThat(remove.json().path("code").asString()).isEqualTo("FORBIDDEN");
        assertThat(list(ba, theirs).size()).isEqualTo(1);

        // the BA's own 현업 요구사항 takes and gives up files as before
        long own = create(directory.principal(ba.get("/api/auth/me").json().path("id").asLong()), ItemType.BIZ_REQ, null);
        long mine = attach(ba, own, "BA.txt", unique("BA 것")).path("id").asLong();
        assertThat(ba.delete("/api/attachments/" + mine, null).status()).isEqualTo(200);
    }

    @Test
    void businessAttachesToOwnBizReqOnly() {
        TestSession biz1 = user(Role.BUSINESS);
        UserPrincipal me = directory.principal(biz1.get("/api/auth/me").json().path("id").asLong());
        long own = create(me, ItemType.BIZ_REQ, null);
        TestSession biz2 = user(Role.BUSINESS);
        long others = create(directory.principal(biz2.get("/api/auth/me").json().path("id").asLong()), ItemType.BIZ_REQ, null);
        assertThat(biz1.upload("/api/items/" + own + "/attachments", "file", "현업 자료.png", PNG).status()).isEqualTo(200);
        TestResponse r = biz1.upload("/api/items/" + others + "/attachments", "file", "남의 것.png", PNG);
        assertThat(r.status()).isEqualTo(403);
        assertThat(r.json().path("code").asString()).isEqualTo("FORBIDDEN");
        assertThat(biz1.upload("/api/items/" + screen() + "/attachments", "file", "화면.png", PNG).status()).isEqualTo(403);
        assertThat(biz1.upload("/api/items/999999999/attachments", "file", "없음.png", PNG).status()).isEqualTo(404);
    }

    @Test
    void deletedItemsTakeNoAttachments() {
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        deleteItem(id);
        assertThat(ba.upload("/api/items/" + id + "/attachments", "file", "a.txt", unique("a")).status()).isEqualTo(404);
    }

    // ---- comments

    @Test
    void viewerAttachesToOwnCommentOnly() {
        TestSession viewer = user(Role.VIEWER);
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        JsonNode mine = threadWithComment(viewer, id, "스크린샷 첨부합니다");
        long myComment = mine.path("comments").get(0).path("id").asLong();
        JsonNode theirs = threadWithComment(ba, id, "BA 의견");
        long theirComment = theirs.path("comments").get(0).path("id").asLong();

        TestResponse ok = viewer.upload("/api/comments/" + myComment + "/attachments", "file", "화면.png", PNG);
        assertThat(ok.status()).as(ok.json().toString()).isEqualTo(200);
        assertThat(ok.json().path("commentId").asLong()).isEqualTo(myComment);
        assertThat(ok.json().path("itemId").isNull()).isTrue();
        TestResponse no = viewer.upload("/api/comments/" + theirComment + "/attachments", "file", "남의 댓글.png", PNG);
        assertThat(no.status()).isEqualTo(403);
        assertThat(no.json().path("code").asString()).isEqualTo("FORBIDDEN");
        assertThat(viewer.upload("/api/comments/999999999/attachments", "file", "없음.png", PNG).status()).isEqualTo(404);

        // the thread carries the comment's live attachments
        JsonNode threads = viewer.get("/api/items/" + id + "/comments").json();
        JsonNode c = null;
        for (JsonNode t : threads) for (JsonNode x : t.path("comments")) if (x.path("id").asLong() == myComment) c = x;
        assertThat(c).isNotNull();
        assertThat(c.path("attachments").size()).isEqualTo(1);
        assertThat(c.path("attachments").get(0).path("fileName").asString()).isEqualTo("화면.png");
        assertThat(c.path("attachments").get(0).path("contentType").asString()).isEqualTo("image/png");
        // a comment attachment is not one of the item's (its history row: commentAttachmentsWriteItemHistory)
        assertThat(list(viewer, id).size()).isZero();

        // remove: the author or ADMIN
        long att = ok.json().path("id").asLong();
        assertThat(ba.delete("/api/attachments/" + att, null).status()).isEqualTo(403);
        assertThat(viewer.delete("/api/attachments/" + att, null).status()).isEqualTo(200);
        assertThat(admin().post("/api/attachments/" + att + "/restore", Map.of()).status()).isEqualTo(200);
    }

    @Test
    void commentAttachmentsWriteItemHistory() {
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        long comment = threadWithComment(ba, id, "캡처 첨부").path("comments").get(0).path("id").asLong();
        long att = ba.upload("/api/comments/" + comment + "/attachments", "file", "캡처.png", PNG).json().path("id").asLong();

        List<JsonNode> added = attachmentRows(history(ba, id));
        assertThat(added).hasSize(1);
        assertThat(added.get(0).path("op").asString()).isEqualTo("UPDATE");
        assertThat(added.get(0).path("oldValue").isNull()).isTrue();
        assertThat(added.get(0).path("newValue").path("id").asLong()).isEqualTo(att);
        assertThat(added.get(0).path("newValue").path("fileName").asString()).isEqualTo("캡처.png");
        assertThat(added.get(0).path("newValue").path("commentId").asLong()).isEqualTo(comment);

        assertThat(ba.delete("/api/attachments/" + att, null).status()).isEqualTo(200);
        assertThat(ba.delete("/api/attachments/" + att, null).status()).isEqualTo(200); // again: no second row
        List<JsonNode> removed = attachmentRows(history(ba, id));
        assertThat(removed).hasSize(2);
        assertThat(removed.get(1).path("newValue").isNull()).isTrue();
        assertThat(removed.get(1).path("oldValue").path("id").asLong()).isEqualTo(att);
        assertThat(removed.get(1).path("oldValue").path("fileName").asString()).isEqualTo("캡처.png");
        assertThat(removed.get(1).path("oldValue").path("commentId").asLong()).isEqualTo(comment);
        // 되돌리기 is for item values only
        assertThat(ba.post("/api/history/" + removed.get(1).path("id").asLong() + "/restore", Map.of()).status()).isEqualTo(400);

        assertThat(ba.post("/api/attachments/" + att + "/restore", Map.of()).status()).isEqualTo(200);
        List<JsonNode> back = attachmentRows(history(ba, id));
        assertThat(back).hasSize(3);
        assertThat(back.get(2).path("newValue").path("commentId").asLong()).isEqualTo(comment);
        // an item's own attachment carries no comment id; the item itself did not change
        long own = attach(ba, id, "정의서.pdf", unique("own")).path("id").asLong();
        JsonNode ownRow = attachmentRows(history(ba, id)).get(3);
        assertThat(ownRow.path("newValue").path("id").asLong()).isEqualTo(own);
        assertThat(ownRow.path("newValue").has("commentId")).isFalse();
        assertThat(ba.get("/api/items/" + id).json().path("version").asLong()).isEqualTo(1);
    }

    @Test
    void attachingToACommentReloadsTheThreads() {
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        long comment = threadWithComment(ba, id, "첨부 예정").path("comments").get(0).path("id").asLong();
        TestWs ws = open(user(Role.DEV, bizCode));
        sub(ws, p, ItemType.SCREEN, null);
        assertThat(ba.upload("/api/comments/" + comment + "/attachments", "file", "a.png", PNG).status()).isEqualTo(200);
        JsonNode m = ws.poll("comments", WAIT);
        assertThat(m.path("item").asLong()).isEqualTo(id);
        assertThat(m.path("counts").path("_row").asInt()).isEqualTo(1);
    }

    // ---- counts

    @Test
    void listPayloadHasCounts() {
        TestSession ba = user(Role.BA, bizCode);
        long a = screen();
        long b = screen();
        attach(ba, a, "1.txt", unique("1"));
        attach(ba, a, "2.txt", unique("2"));
        long gone = attach(ba, a, "3.txt", unique("3")).path("id").asLong();
        ba.delete("/api/attachments/" + gone, null);
        JsonNode counts = ba.get("/api/projects/" + p + "/items?type=SCREEN").json().path("attachmentCounts");
        assertThat(counts.path(String.valueOf(a)).asInt()).isEqualTo(2);
        assertThat(counts.has(String.valueOf(b))).isFalse();
        assertThat(ba.get("/api/items/" + a + "/attachment-count").json().path("count").asInt()).isEqualTo(2);
        assertThat(ba.get("/api/items/" + b + "/attachment-count").json().path("count").asInt()).isZero();
    }

    @Test
    void countsLeaveOutDeletedItemsAndChildrenOfDeletedParents() {
        TestSession ba = user(Role.BA, bizCode);
        long parent = screen();
        long child = create(admin, ItemType.SCREEN_IO, parent);
        attach(ba, parent, "p.txt", unique("p"));
        attach(ba, child, "c.txt", unique("c"));
        assertThat(ba.get("/api/projects/" + p + "/items?type=SCREEN_IO").json().path("attachmentCounts").path(String.valueOf(child)).asInt())
                .isEqualTo(1);
        deleteItem(parent);
        assertThat(ba.get("/api/projects/" + p + "/items?type=SCREEN").json().path("attachmentCounts").has(String.valueOf(parent))).isFalse();
        assertThat(ba.get("/api/projects/" + p + "/items?type=SCREEN_IO").json().path("attachmentCounts").has(String.valueOf(child))).isFalse();
        assertThat(ba.get("/api/items/" + parent + "/attachment-count").json().path("count").asInt()).isZero();
        restoreItem(parent);
        assertThat(ba.get("/api/projects/" + p + "/items?type=SCREEN_IO").json().path("attachmentCounts").path(String.valueOf(child)).asInt())
                .isEqualTo(1);
    }

    @Test
    void countsPushedOverWs() {
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        TestWs ws = open(user(Role.DEV, bizCode));
        sub(ws, p, ItemType.SCREEN, null);
        long att = attach(ba, id, "a.txt", unique("a")).path("id").asLong();
        JsonNode m = ws.poll("attachments", WAIT);
        assertThat(m.path("project").asLong()).isEqualTo(p);
        assertThat(m.path("type").asString()).isEqualTo("SCREEN");
        assertThat(m.path("item").asLong()).isEqualTo(id);
        assertThat(m.path("count").asInt()).isEqualTo(1);
        ba.delete("/api/attachments/" + att, null);
        assertThat(ws.poll("attachments", WAIT).path("count").asInt()).isZero();
        ba.post("/api/attachments/" + att + "/restore", Map.of());
        assertThat(ws.poll("attachments", WAIT).path("count").asInt()).isEqualTo(1);
    }

    @Test
    void childCountsGoToTheFlatListAndTheParentsList() {
        TestSession ba = user(Role.BA, bizCode);
        long parent = screen();
        long child = create(admin, ItemType.SCREEN_IO, parent);
        TestWs flat = open(ba);
        sub(flat, p, ItemType.SCREEN_IO, null);
        TestWs byParent = open(user(Role.DEV, bizCode));
        sub(byParent, p, ItemType.SCREEN_IO, parent);
        attach(ba, child, "io.txt", unique("io"));
        assertThat(flat.poll("attachments", WAIT).path("item").asLong()).isEqualTo(child);
        assertThat(byParent.poll("attachments", WAIT).path("count").asInt()).isEqualTo(1);
    }

    @Test
    void restoringAnItemPushesItsCount() {
        TestSession ba = user(Role.BA, bizCode);
        long id = screen();
        attach(ba, id, "a.txt", unique("a"));
        deleteItem(id);
        TestWs ws = open(ba);
        sub(ws, p, ItemType.SCREEN, null);
        restoreItem(id);
        JsonNode m = ws.poll("attachments", WAIT);
        assertThat(m.path("item").asLong()).isEqualTo(id);
        assertThat(m.path("count").asInt()).isEqualTo(1);
    }

    // ---- GC

    private String orphan(byte[] bytes, OffsetDateTime createdAt) throws Exception {
        BlobStore.StoredBlob b = blobs.put(new java.io.ByteArrayInputStream(bytes));
        jdbc.sql("insert into blob_file (sha256, size, created_at) values (?, ?, ?)").param(b.sha256()).param(b.size()).param(createdAt).update();
        return b.sha256();
    }

    @Test
    void gcRunsAtThreeInTheMorningSeoulTime() throws Exception {
        Scheduled s = BlobGc.class.getDeclaredMethod("nightly").getAnnotation(Scheduled.class);
        assertThat(s.cron()).isEqualTo("0 0 3 * * *");
        assertThat(s.zone()).isEqualTo("Asia/Seoul");
    }

    @Test
    void gcDeletesOnlyOldUnreferencedBlobs() throws Exception {
        OffsetDateTime old = clock.instant().minus(Duration.ofDays(2)).atOffset(ZoneOffset.UTC);
        String stale = orphan(unique("고아"), old);
        String recent = orphan(unique("방금 올린"), clock.instant().atOffset(ZoneOffset.UTC));
        TestSession ba = user(Role.BA, bizCode);
        byte[] kept = unique("지운 첨부");
        long att = attach(ba, screen(), "kept.txt", kept).path("id").asLong();
        ba.delete("/api/attachments/" + att, null);
        jdbc.sql("update blob_file set created_at = ? where sha256 = ?").param(old).param(sha(kept)).update();

        assertThat(gc.collect()).isGreaterThanOrEqualTo(1);
        assertThat(blobRows(stale)).isZero();
        assertThat(Files.exists(blobs.path(stale))).isFalse();
        assertThat(blobRows(recent)).isEqualTo(1); // may still be on its way to an attachment row
        assertThat(Files.exists(blobs.path(recent))).isTrue();
        assertThat(blobRows(sha(kept))).isEqualTo(1); // a removed attachment still refers to it
        assertThat(Files.exists(blobs.path(sha(kept)))).isTrue();
    }

    @Test
    void anUploadOfAnOrphansContentKeepsItFromTheGc() throws Exception {
        byte[] bytes = unique("다시 올린 고아");
        String sha = orphan(bytes, clock.instant().minus(Duration.ofDays(2)).atOffset(ZoneOffset.UTC));
        TestSession ba = user(Role.BA, bizCode);
        long att = attach(ba, screen(), "again.txt", bytes).path("id").asLong();
        ba.delete("/api/attachments/" + att, null);
        // the attachment row alone keeps it; and created_at was bumped by the upload
        OffsetDateTime created = jdbc.sql("select created_at from blob_file where sha256 = ?").param(sha).query(OffsetDateTime.class).single();
        assertThat(created.toInstant()).isAfter(clock.instant().minus(Duration.ofHours(1)));
        gc.collect();
        assertThat(blobRows(sha)).isEqualTo(1);
        assertThat(Files.readAllBytes(blobs.path(sha))).isEqualTo(bytes);
    }
}
