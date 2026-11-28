package req.flow;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * 구현 진행: of the live 산출물 a BA 요구사항 or IT 요건 links to, how many are 작성완료, the same in its 진행 줄, the
 * 추적표 and the 현황. A deleted 산출물 and a child do not count.
 */
class BuildTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private UserPrincipal admin;
    private long p;
    private long mg;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("B" + UUID.randomUUID().toString().substring(0, 8), "구현", null);
        mg = projects.createBiz(p, "MG", "증거금").id();
    }

    private long create(ItemType type, Long parentId, Map<String, Object> values) {
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(type, parentId, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private long table(String name, boolean done) {
        long id = create(ItemType.TABLE, null, Map.of("name", name, "code", name.toUpperCase(), "biz", "MG"));
        if (done) assertThat(items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(id, "status", "작성완료")), List.of(), List.of(), List.of()))
                .rejected()).isEmpty();
        return id;
    }

    @Test
    void itCountsTheLiveDeliverablesAtDoneOfAllLinked() {
        long ba = create(ItemType.BA_REQ, null, Map.of("name", "BA", "biz", "MG", "fields.content", "내용"));
        long it = create(ItemType.IT_REQ, null, Map.of("name", "IT", "biz", "MG"));
        long none = create(ItemType.BA_REQ, null, Map.of("name", "연결 없음", "biz", "MG", "fields.content", "내용"));
        long done = table("t_done", true);
        long writing = table("t_writing", false);
        long gone = table("t_gone", true);
        long column = create(ItemType.TABLE_COLUMN, writing, Map.of("name", "컬럼", "code", "C1", "fields.data_type", "VARCHAR"));
        for (long d : List.of(done, writing, gone, column)) links.add(admin, LinkType.REQ_ITEM, ba, d, Map.of());
        links.add(admin, LinkType.REQ_ITEM, it, writing, Map.of());
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(gone), List.of(), List.of()));

        TestSession s = admin();
        assertThat(build(s.get("/api/items/" + ba + "/flow").json())).isEqualTo("1/2");
        assertThat(build(s.get("/api/items/" + it + "/flow").json())).isEqualTo("0/1");
        assertThat(build(s.get("/api/items/" + none + "/flow").json())).isEqualTo("0/0");
        assertThat(s.get("/api/items/" + done + "/flow").json().path("build").isNull()).as("a 산출물 has none").isTrue();

        JsonNode builds = s.get("/api/projects/" + p + "/trace-matrix").json().path("builds");
        assertThat(build(builds.path(String.valueOf(ba)))).isEqualTo("1/2");
        assertThat(build(builds.path(String.valueOf(it)))).isEqualTo("0/1");
        assertThat(builds.has(String.valueOf(none))).as("nothing linked").isFalse();

        JsonNode status = s.get("/api/projects/" + p + "/status").json().path("builds");
        assertThat(status).hasSize(2);
        for (JsonNode b : status) {
            assertThat(b.path("bizId").asLong()).isEqualTo(mg);
            String figure = b.path("done").asInt() + "/" + b.path("total").asInt() + " " + b.path("items").asInt();
            assertThat(figure).isEqualTo(b.path("type").asString().equals("BA_REQ") ? "1/2 1" : "0/1 1");
        }
    }

    private static String build(JsonNode b) {
        return b.path("build").isMissingNode() ? b.path("done").asInt() + "/" + b.path("total").asInt()
                : b.path("build").path("done").asInt() + "/" + b.path("build").path("total").asInt();
    }
}
