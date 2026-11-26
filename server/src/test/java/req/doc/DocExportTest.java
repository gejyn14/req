package req.doc;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.InputStream;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.attachment.BlobStore;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestSession;

/**
 * POST /api/projects/{p}/documents/export: the documents of the listed items of a type that has documents, as one zip
 * of their stored markdown and their own pictures, written as it is read.
 */
class DocExportTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired UserDirectory directory;
    @Autowired ProjectService projects;
    @Autowired BlobStore blobs;

    private UserPrincipal admin;
    private long p;
    private long bizId;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        String biz = "Z" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        jdbc.sql("""
                insert into biz (project_id, code, name, sort_key)
                values (?, ?, ?, lpad((select count(*) + 1 from biz where project_id = ?)::text, 8, '0'))""")
                .param(p).param(biz).param(biz).param(p).update();
        bizId = jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(biz).query(Long.class).single();
    }

    private long create(long project, ItemType type, String name, Long biz) {
        Map<String, Object> values = new HashMap<>();
        values.put("name", name);
        if (biz != null) values.put("biz", biz);
        BatchResult r = items.apply(admin, project, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private String code(long item) {
        return jdbc.sql("select code from item where id = ?").param(item).query(String.class).single();
    }

    /** The item's readable copy as a writer's browser would have sent it, markdown and all. */
    private void stored(long item, String markdown) {
        jdbc.sql("""
                insert into doc (item_id, readable, text, markdown, readable_seq)
                values (?, '{"type":"doc","content":[{"type":"paragraph"}]}'::jsonb, '', ?, 1)""")
                .param(item).param(markdown).update();
    }

    private long picture(TestSession s, long item, byte[] bytes) {
        return s.upload("/api/items/" + item + "/attachments", "file", "그림.png", bytes).json().path("id").asLong();
    }

    private static byte[] png(String tag) {
        return ("\u0089PNG\r\n\u001a\n" + tag + UUID.randomUUID()).getBytes(StandardCharsets.ISO_8859_1);
    }

    private static Map<String, byte[]> unzip(InputStream in) throws Exception {
        Map<String, byte[]> out = new LinkedHashMap<>();
        try (ZipInputStream zip = new ZipInputStream(in, StandardCharsets.UTF_8)) {
            for (ZipEntry e; (e = zip.getNextEntry()) != null; ) out.put(e.getName(), zip.readAllBytes());
        }
        return out;
    }

    private HttpResponse<InputStream> export(TestSession s, long project, String type, List<Long> ids) {
        Map<String, Object> body = new HashMap<>();
        body.put("type", type);
        body.put("itemIds", ids);
        return s.postForStream("/api/projects/" + project + "/documents/export", body);
    }

    @Test
    void aListsDocumentsComeAsOneZipOfTheirMarkdownAndOnlyTheirOwnPicturesStreamed() throws Exception {
        TestSession s = admin();
        long a = create(p, ItemType.SCREEN, "주문 등록/조회", bizId);
        long b = create(p, ItemType.SCREEN, "주문 취소", bizId);
        long notListed = create(p, ItemType.SCREEN, "목록에 없는 화면", bizId);
        long deleted = create(p, ItemType.SCREEN, "지운 화면", bizId);
        long noDocument = create(p, ItemType.SCREEN, "문서를 연 적 없는 화면", bizId);
        long requirement = create(p, ItemType.BA_REQ, "다른 종류", bizId);
        long otherProject = projects.createProject("O" + UUID.randomUUID().toString().substring(0, 8), "다른 프로젝트", null);
        long elsewhere = create(otherProject, ItemType.SCREEN, "다른 프로젝트 화면", null);

        byte[] aBytes = png("a");
        byte[] bBytes = png("b");
        long aPic = picture(s, a, aBytes);
        long bPic = picture(s, b, bBytes);
        long hidden = picture(s, notListed, png("hidden"));
        String aMd = "# 주문\n\n![캡처.png](images/" + aPic + ".png)\n\n남의 그림 ![x](images/" + hidden + ".png)\n";
        String bMd = "취소 화면 ![취소.png](images/" + bPic + ".png)\n\n같은 그림 ![취소.png](images/" + bPic + ".png)\n";
        stored(a, aMd);
        stored(b, bMd);
        stored(notListed, "목록에 없음 ![x](images/" + hidden + ".png)\n");
        stored(deleted, "지움\n");
        stored(requirement, "요구사항\n");
        stored(elsewhere, "다른 곳\n");
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(deleted), List.of(), List.of()));

        TestSession viewer = user(Role.VIEWER);
        HttpResponse<InputStream> r = export(viewer, p, "SCREEN", List.of(a, deleted, noDocument, requirement, elsewhere, b));
        assertThat(r.statusCode()).isEqualTo(200);
        assertThat(r.headers().firstValue("content-type")).hasValue("application/zip");
        assertThat(r.headers().firstValue("content-length")).as("written as it is read, never sized first").isEmpty();
        assertThat(r.headers().firstValue("transfer-encoding")).hasValue("chunked");
        assertThat(r.headers().firstValue("content-disposition").orElseThrow()).contains(".zip");
        Map<String, byte[]> zip = unzip(r.body());

        assertThat(new ArrayList<>(zip.keySet())).containsExactly(
                code(a) + " 주문 등록조회.md", "images/" + aPic + ".png",
                code(b) + " 주문 취소.md", "images/" + bPic + ".png");
        assertThat(new String(zip.get(code(a) + " 주문 등록조회.md"), StandardCharsets.UTF_8)).isEqualTo(aMd);
        assertThat(zip.get("images/" + aPic + ".png")).isEqualTo(aBytes);
        assertThat(zip.get("images/" + bPic + ".png")).isEqualTo(bBytes);
    }

    @Test
    void aDocumentWhosePictureFileIsMissingStillExportsAndSoDoTheNext() throws Exception {
        TestSession s = admin();
        long a = create(p, ItemType.SCREEN, "그림 잃은 화면", bizId);
        long b = create(p, ItemType.SCREEN, "다음 화면", bizId);
        long gone = picture(s, a, png("gone"));
        String sha = jdbc.sql("select sha256 from attachment where id = ?").param(gone).query(String.class).single();
        Files.delete(blobs.path(sha));
        stored(a, "그림 ![x](images/" + gone + ".png) 끝\n");
        stored(b, "다음\n");

        HttpResponse<InputStream> r = export(s, p, "SCREEN", List.of(a, b));
        assertThat(r.statusCode()).isEqualTo(200);
        Map<String, byte[]> zip = unzip(r.body());
        assertThat(new ArrayList<>(zip.keySet())).containsExactly(code(a) + " 그림 잃은 화면.md", code(b) + " 다음 화면.md");
    }

    @Test
    void onlyATypeWhoseTemplateHasDocumentsExports() {
        TestSession s = admin();
        long requirement = create(p, ItemType.BA_REQ, "요구사항", bizId);
        assertThat(export(s, p, "BA_REQ", List.of(requirement)).statusCode()).isEqualTo(400);
        assertThat(export(s, Long.MAX_VALUE, "SCREEN", List.of(requirement)).statusCode()).isEqualTo(404);
    }
}
