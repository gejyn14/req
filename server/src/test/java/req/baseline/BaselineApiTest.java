package req.baseline;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.FieldEdit;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/** 기준선 through the API: what is copied, what it reads as after renames, who may take and delete one, and 기준선 비교. */
class BaselineApiTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired BaselineService baselines;
    @Autowired UserDirectory directory;
    @Autowired DataSource dataSource;

    private UserPrincipal admin;
    private TestSession adminApi;
    private long p;
    private long mg;
    private long edw;

    @BeforeEach
    void project() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        adminApi = admin();
        p = projects.createProject("B" + UUID.randomUUID().toString().substring(0, 8), "기준선", null);
        // Not MG or WINGS+: DevSeedTest counts those in every project.
        mg = projects.createBiz(p, "BL", "증거금").id();
        edw = projects.createSystem(p, "EDW").id();
    }

    private long create(ItemType type, Long parent, Map<String, Object> values) {
        var r = items.apply(admin, p, new Batch(List.of(new NewItem(type, parent, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private long screen(String name) {
        return create(ItemType.SCREEN, null, Map.of("name", name, "biz", "증거금"));
    }

    private void edit(long id, String field, Object value) {
        var r = items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(id, field, value)), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
    }

    private void delete(long id) {
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of()));
    }

    private long take(String name) {
        TestResponse r = adminApi.post("/api/projects/" + p + "/baselines", Map.of("name", name));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json().path("id").asLong();
    }

    private JsonNode list(long baseline, ItemType type) {
        TestResponse r = adminApi.get("/api/projects/" + p + "/baselines/" + baseline + "/items?type=" + type);
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    private static List<String> names(JsonNode list) {
        List<String> out = new ArrayList<>();
        list.path("items").forEach(i -> out.add(i.path("name").asString()));
        return out;
    }

    private JsonNode diff(long item, long baseline) {
        TestResponse r = adminApi.get("/api/items/" + item + "/baseline-diff?baseline=" + baseline);
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    @Test
    void onlyAdminTakesAndDeletesABaselineAndEveryRoleReadsThem() {
        TestSession ba = user(Role.BA, "MG");
        TestSession viewer = loginFresh(uniqueLogin(), Role.VIEWER);
        screen("계좌조회");

        assertThat(ba.post("/api/projects/" + p + "/baselines", Map.of("name", "현행 기준선")).status()).isEqualTo(403);
        long b = take("현행 기준선");
        assertThat(adminApi.post("/api/projects/" + p + "/baselines", Map.of("name", "현행 기준선")).json().path("code").asString())
                .isEqualTo("DUPLICATE_NAME");
        assertThat(adminApi.post("/api/projects/" + p + "/baselines", Map.of("name", "  ")).status()).isEqualTo(400);

        JsonNode seen = viewer.get("/api/projects/" + p + "/baselines").json();
        assertThat(seen.size()).isEqualTo(1);
        assertThat(seen.get(0).path("name").asString()).isEqualTo("현행 기준선");
        assertThat(seen.get(0).path("itemCount").asInt()).isEqualTo(1);
        assertThat(seen.get(0).path("createdBy").path("id").asLong()).isEqualTo(admin.id());
        assertThat(viewer.get("/api/projects/" + p + "/baselines/" + b + "/items?type=SCREEN").status()).isEqualTo(200);

        assertThat(ba.delete("/api/projects/" + p + "/baselines/" + b, Map.of()).status()).isEqualTo(403);
        assertThat(viewer.delete("/api/projects/" + p + "/baselines/" + b, Map.of()).status()).isEqualTo(403);
        assertThat(adminApi.delete("/api/projects/" + p + "/baselines/" + b, Map.of()).status()).isEqualTo(204);
        assertThat(viewer.get("/api/projects/" + p + "/baselines").json().size()).isZero();
    }

    @Test
    void theCopyHoldsLiveItemsAndLinksAndLeavesOutDeletedItemsAndChildrenOfDeletedParents() {
        long kept = screen("남는 화면");
        long gone = screen("지운 화면");
        long program = create(ItemType.PROGRAM, null, Map.of("name", "남는 프로그램", "biz", "증거금"));
        long deletedProgram = create(ItemType.PROGRAM, null, Map.of("name", "지운 프로그램", "biz", "증거금"));
        long table = create(ItemType.TABLE, null, Map.of("code", "TB_KEEP", "biz", "증거금"));
        long column = create(ItemType.TABLE_COLUMN, table, Map.of("code", "COL_A"));
        long goneTable = create(ItemType.TABLE, null, Map.of("code", "TB_GONE", "biz", "증거금"));
        long orphan = create(ItemType.TABLE_COLUMN, goneTable, Map.of("code", "COL_B"));
        links.add(admin, LinkType.USES, kept, program, Map.of());
        links.add(admin, LinkType.USES, kept, deletedProgram, Map.of());
        delete(gone);
        delete(deletedProgram);
        delete(goneTable);

        long b = take("현행 기준선");

        JsonNode screens = list(b, ItemType.SCREEN);
        assertThat(names(screens)).containsExactly("남는 화면");
        assertThat(screens.path("links").size()).isEqualTo(1);
        assertThat(screens.path("links").get(0).path("toId").asLong()).isEqualTo(program);
        List<Long> ends = new ArrayList<>();
        screens.path("ends").forEach(e -> ends.add(e.path("id").asLong()));
        assertThat(ends).containsExactlyInAnyOrder(kept, program);
        JsonNode columns = list(b, ItemType.TABLE_COLUMN);
        List<Long> columnIds = new ArrayList<>();
        columns.path("items").forEach(i -> columnIds.add(i.path("id").asLong()));
        assertThat(columnIds).containsExactly(column).doesNotContain(orphan);
        assertThat(columns.path("refs").findValuesAsString("code")).contains("TB_KEEP");
        JsonNode view = adminApi.get("/api/projects/" + p + "/baselines").json().get(0);
        assertThat(view.path("itemCount").asInt()).isEqualTo(4);
        assertThat(view.path("linkCount").asInt()).isEqualTo(1);
    }

    @Test
    void aBaselineReadsWithTheNamesAndLabelsItWasTakenWith() {
        JsonNode me = user(Role.BA, "MG").get("/api/auth/me").json();
        long owner = me.path("id").asLong();
        String ownerName = me.path("displayName").asString();
        long s = create(ItemType.SCREEN, null, Map.of("name", "계좌조회", "biz", "증거금", "system", "EDW", "owner", me.path("login").asString(),
                "fields.menu_path", "증거금 > 조회"));
        long b = take("현행 기준선");

        edit(s, "name", "위탁계좌조회");
        assertThat(adminApi.patch("/api/admin/projects/" + p + "/biz/" + mg, Map.of("name", "위탁증거금")).status()).isEqualTo(200);
        assertThat(adminApi.patch("/api/admin/projects/" + p + "/systems/" + edw, Map.of("name", "EDW2")).status()).isEqualTo(200);
        assertThat(adminApi.patch("/api/admin/users/" + owner, Map.of("displayName", "새 이름")).status()).isEqualTo(200);
        templates.updateField(admin, p, ItemType.SCREEN, "menu_path", "메뉴", Map.of(), false);

        JsonNode screens = list(b, ItemType.SCREEN);
        assertThat(names(screens)).containsExactly("계좌조회");
        assertThat(screens.path("names").path("biz").path(String.valueOf(mg)).asString()).isEqualTo("증거금");
        assertThat(screens.path("names").path("systems").path(String.valueOf(edw)).asString()).isEqualTo("EDW");
        assertThat(screens.path("names").path("users").path(String.valueOf(owner)).asString()).isEqualTo(ownerName);
        JsonNode template = adminApi.get("/api/projects/" + p + "/baselines/" + b + "/templates/SCREEN?biz=" + mg).json();
        assertThat(labelOf(template, "menu_path")).isEqualTo("메뉴 경로");
        assertThat(labelOf(diff(s, b).path("template"), "menu_path")).isEqualTo("메뉴 경로");
    }

    private static String labelOf(JsonNode template, String key) {
        for (JsonNode f : template.path("fields")) if (f.path("key").asString().equals(key)) return f.path("label").asString();
        return null;
    }

    /**
     * The copy is one snapshot: an edit of two screens that commits while a creation is under way is in the copy as a
     * whole or not at all. The creation is held after its first read (an uncommitted baseline of the same name blocks
     * its insert) while the edit commits, so a copy taken in more than one snapshot would hold the edit.
     */
    @Test
    void anEditCommittedWhileABaselineIsTakenIsWhollyOutAndOneCommittedBeforeIsWhollyIn() throws Exception {
        long a = screen("a0");
        long c = screen("c0");
        var pool = Executors.newSingleThreadExecutor();
        try (Connection blocker = dataSource.getConnection()) {
            blocker.setAutoCommit(false);
            try (var st = blocker.prepareStatement("insert into baseline (project_id, name, stage_id, created_by, created_at, item_count, link_count, "
                    + "labels) values (?, '현행 기준선', (select min(id) from baseline_stage where project_id = ?), ?, now(), 0, 0, '{}')")) {
                st.setLong(1, p);
                st.setLong(2, p);
                st.setLong(3, admin.id());
                st.executeUpdate();
            }
            Future<BaselineView> taking = pool.submit(() -> baselines.create(admin, p, "현행 기준선", null, null));
            waitUntilBlocked();
            items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(a, "name", "a1"), new FieldEdit(c, "name", "c1")), List.of(),
                    List.of(), List.of()));
            blocker.rollback();
            long during = taking.get(30, TimeUnit.SECONDS).id();
            assertThat(names(list(during, ItemType.SCREEN))).containsExactlyInAnyOrder("a0", "c0");
        } finally {
            pool.shutdownNow();
        }
        long after = take("다음 기준선");
        assertThat(names(list(after, ItemType.SCREEN))).containsExactlyInAnyOrder("a1", "c1");
    }

    private void waitUntilBlocked() throws InterruptedException {
        long deadline = System.nanoTime() + Duration.ofSeconds(20).toNanos();
        while (System.nanoTime() < deadline) {
            long waiting = jdbc.sql("select count(*) from pg_stat_activity where wait_event_type = 'Lock' and query like 'insert into baseline %'")
                    .query(Long.class).single();
            if (waiting > 0) return;
            Thread.sleep(20);
        }
        throw new AssertionError("the creation never waited on the blocking baseline");
    }

    @Test
    void eachItemComparesAsSameChangedAddedSinceOrRemovedSince() {
        long same = screen("그대로");
        long changed = screen("바뀌기 전");
        long removed = screen("지워질 화면");
        long b = take("현행 기준선");
        edit(changed, "name", "바뀐 뒤");
        delete(removed);
        long added = screen("새 화면");
        long bornAndGone = screen("잠깐 있던 화면");
        delete(bornAndGone);

        JsonNode s = diff(same, b);
        assertThat(s.path("state").asString()).isEqualTo("SAME");
        assertThat(s.path("changed").size()).isZero();

        JsonNode c = diff(changed, b);
        assertThat(c.path("state").asString()).isEqualTo("CHANGED");
        assertThat(c.path("before").path("name").asString()).isEqualTo("바뀌기 전");
        assertThat(c.path("after").path("name").asString()).isEqualTo("바뀐 뒤");
        assertThat(c.path("changed").valueStream().map(JsonNode::asString).toList()).containsExactly("name");
        assertThat(c.path("baseline").path("id").asLong()).isEqualTo(b);

        JsonNode r = diff(removed, b);
        assertThat(r.path("state").asString()).isEqualTo("REMOVED_SINCE");
        assertThat(r.path("before").path("name").asString()).isEqualTo("지워질 화면");
        assertThat(r.path("after").isNull()).isTrue();

        JsonNode a = diff(added, b);
        assertThat(a.path("state").asString()).isEqualTo("ADDED_SINCE");
        assertThat(a.path("before").isNull()).isTrue();
        assertThat(a.path("after").path("name").asString()).isEqualTo("새 화면");

        assertThat(adminApi.get("/api/items/" + bornAndGone + "/baseline-diff?baseline=" + b).status()).isEqualTo(404);
        long other = projects.createProject("O" + UUID.randomUUID().toString().substring(0, 8), "다른 프로젝트", null);
        long foreign = items.apply(admin, other, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, Map.of("name", "남의 화면"))),
                List.of(), List.of(), List.of(), List.of())).createdIds().get(0);
        assertThat(adminApi.get("/api/items/" + foreign + "/baseline-diff?baseline=" + b).status()).isEqualTo(404);
    }

    @Test
    void aRichTextBodyComparesByItsText() {
        long req = create(ItemType.BIZ_REQ, null, Map.of("name", "증거금 한도", "biz", "증거금", "fields.content", rich(text("한도를 올린다"))));
        long b = take("현행 기준선");

        edit(req, "fields.content", rich(bold("한도를 올린다")));
        JsonNode styled = diff(req, b);
        assertThat(styled.path("state").asString()).isEqualTo("SAME");
        assertThat(styled.path("changed").size()).isZero();

        edit(req, "fields.content", rich(text("한도를 내린다")));
        JsonNode reworded = diff(req, b);
        assertThat(reworded.path("state").asString()).isEqualTo("CHANGED");
        assertThat(reworded.path("changed").valueStream().map(JsonNode::asString).toList()).containsExactly("fields.content");
    }

    private static Map<String, Object> text(String s) {
        return Map.of("type", "text", "text", s);
    }

    private static Map<String, Object> bold(String s) {
        return Map.of("type", "text", "text", s, "marks", List.of(Map.of("type", "bold")));
    }

    private static Map<String, Object> rich(Map<String, Object> inline) {
        Map<String, Object> paragraph = new LinkedHashMap<>();
        paragraph.put("type", "paragraph");
        paragraph.put("content", List.of(inline));
        return Map.of("doc", Map.of("type", "doc", "content", List.of(paragraph)));
    }

    @Test
    void deletingABaselineDeletesItsCopy() {
        long s = screen("계좌조회");
        long program = create(ItemType.PROGRAM, null, Map.of("name", "조회 프로그램", "biz", "증거금"));
        links.add(admin, LinkType.USES, s, program, Map.of());
        long b = take("현행 기준선");
        assertThat(rows("baseline_item", b)).isEqualTo(2);
        assertThat(rows("baseline_link", b)).isEqualTo(1);

        assertThat(adminApi.delete("/api/projects/" + p + "/baselines/" + b, Map.of()).status()).isEqualTo(204);

        assertThat(rows("baseline_item", b)).isZero();
        assertThat(rows("baseline_link", b)).isZero();
        assertThat(adminApi.get("/api/projects/" + p + "/baselines/" + b + "/items?type=SCREEN").status()).isEqualTo(404);
        assertThat(adminApi.delete("/api/projects/" + p + "/baselines/" + b, Map.of()).status()).isEqualTo(404);
    }

    /**
     * Until autovacuum gets to them, a new baseline_id reads to the planner as one row. On the launch rehearsal's 50,050
     * items, once the first 기준선 had been analyzed, the second one's link copy planned a loop over both ends' items and
     * ran for minutes. The copy now leaves the planner counting its rows.
     */
    @Test
    void aBaselineLeavesThePlannerCountingItsRows() {
        List<NewItem> news = new ArrayList<>();
        for (int i = 0; i < 200; i++) {
            news.add(new NewItem(ItemType.SCREEN, null, null, Map.of("name", "화면 " + i, "biz", "증거금")));
            news.add(new NewItem(ItemType.PROGRAM, null, null, Map.of("name", "프로그램 " + i, "biz", "증거금")));
        }
        assertThat(items.apply(admin, p, new Batch(news, List.of(), List.of(), List.of(), List.of())).rejected()).isEmpty();
        jdbc.sql("""
                with s as (select id, row_number() over (order by id) n from item where project_id = ? and item_type = 'SCREEN'),
                     g as (select id, row_number() over (order by id) n from item where project_id = ? and item_type = 'PROGRAM')
                insert into link (project_id, link_type, from_id, to_id, created_by)
                select ?, 'USES', s.id, g.id, ? from s join g on g.n in (s.n, s.n % 200 + 1, (s.n + 1) % 200 + 1)""")
                .param(p).param(p).param(p).param(admin.id()).update();
        take("첫 기준선");
        jdbc.sql("analyze baseline_item").update();
        jdbc.sql("analyze baseline_link").update();

        long b = take("다음 기준선");

        assertThat(rows("baseline_item", b)).isEqualTo(400);
        assertThat(rows("baseline_link", b)).isEqualTo(600);
        assertThat(estimate("baseline_item", b)).isGreaterThan(200);
        assertThat(estimate("baseline_link", b)).isGreaterThan(300);
    }

    private long estimate(String table, long baseline) {
        String plan = jdbc.sql("explain select * from " + table + " where baseline_id = " + baseline).query(String.class).list().get(0);
        Matcher m = Pattern.compile("rows=(\\d+)").matcher(plan);
        assertThat(m.find()).as(plan).isTrue();
        return Long.parseLong(m.group(1));
    }

    private long rows(String table, long baseline) {
        return jdbc.sql("select count(*) from " + table + " where baseline_id = ?").param(baseline).query(Long.class).single();
    }
}
