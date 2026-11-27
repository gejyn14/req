package req.usage;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.dhatim.fastexcel.Workbook;
import org.dhatim.fastexcel.Worksheet;
import org.assertj.core.api.SoftAssertions;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.comment.CommentService;
import req.excel.ColumnMap;
import req.excel.ImportRequest;
import req.excel.ImportService;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * GET /api/admin/projects/{p}/usage on a project seeded day by day. The days are in June 2031, which no other test uses,
 * so the counts by day are exactly this test's; accounts are global, so they are compared before and after.
 */
class UsageMetricsTest extends IntegrationTest {

    /** Seoul 2031-05-16 23:00, the day before the window. */
    private static final Instant BEFORE_WINDOW = Instant.parse("2031-05-16T14:00:00Z");
    /** Seoul 2031-05-17 00:00, the window's first instant. */
    private static final Instant WINDOW_START = Instant.parse("2031-05-16T15:00:00Z");
    /** Seoul 2031-06-01 10:00. */
    private static final Instant D1 = Instant.parse("2031-06-01T01:00:00Z");
    /** Seoul 2031-06-15 01:00, still the 14th in UTC; the page is read then, so the window ends that day. */
    private static final Instant D2 = Instant.parse("2031-06-14T16:00:00Z");
    /** Days of their own, outside the window above, for someone moved from one 업무 to another. */
    private static final Instant MOVED_FROM = Instant.parse("2031-08-01T01:00:00Z");
    private static final Instant MOVED_TO = Instant.parse("2031-08-10T01:00:00Z");

    @Autowired ItemService items;
    @Autowired ImportService imports;
    @Autowired CommentService comments;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    @AfterEach
    void realTime() {
        clock.set(Instant.now());
    }

    @Test
    void eachMetricCountsTheSeededActivity() {
        clock.set(D1);
        TestSession admin = admin();
        long p = projects.createProject("U" + UUID.randomUUID().toString().substring(0, 8), "사용 현황", null);
        long a = projects.createBiz(p, "UA", "가업무").id();
        long b = projects.createBiz(p, "UB", "나업무").id();
        long c = projects.createBiz(p, "UC", "다업무").id();
        Map<Role, JsonNode> accountsBefore = accounts(admin.get(usage(p)).json());

        String bizLogin = uniqueLogin(), baLogin = uniqueLogin(), devLogin = uniqueLogin(), dormant = uniqueLogin();
        createUser(bizLogin, Role.BUSINESS);
        createUser(baLogin, Role.BA);
        createUser(devLogin, Role.DEV);
        createUserWithTempPassword(dormant, Role.VIEWER);
        assign(admin, baLogin, a);
        assign(admin, devLogin, a);
        UserPrincipal biz = principal(bizLogin), ba = principal(baLogin), dev = principal(devLogin), adm = principal("admin");
        TestSession bizSession = login(bizLogin), baSession = login(baLogin);

        clock.set(BEFORE_WINDOW);
        create(biz, p, ItemType.BIZ_REQ, Map.of("name", "창 밖", "biz", "UA", "fields.content", "내용"));
        clock.set(WINDOW_START);
        create(biz, p, ItemType.BIZ_REQ, Map.of("name", "창 첫날", "biz", "UA", "fields.content", "내용"));

        clock.set(D1);
        long h1 = create(biz, p, ItemType.BIZ_REQ, Map.of("name", "쓴 것", "biz", "UA", "fields.content", "내용"));
        create(biz, p, ItemType.BIZ_REQ, Map.of("name", "내용 없음", "biz", "UA"));
        importBizReqs(adm, p, "UB");

        clock.set(D2);
        bizSession.get("/api/projects");
        baSession.get("/api/projects");
        create(ba, p, ItemType.GOAL, Map.of("name", "목표", "biz", "UA"));
        create(ba, p, ItemType.BA_REQ, Map.of("name", "BA", "biz", "UA", "fields.content", "내용"));
        long gone = create(ba, p, ItemType.BA_REQ, Map.of("name", "지울 것", "biz", "UA", "fields.content", "내용"));
        apply(ba, p, new Batch(List.of(), List.of(), List.of(gone), List.of(), List.of()));
        create(dev, p, ItemType.SCREEN, Map.of("name", "화면", "biz", "UA"));
        create(adm, p, ItemType.GOAL, Map.of("name", "업무 없는 목표"));
        clock.advance(Duration.ofMinutes(1));
        Instant commented = clock.instant();
        comments.create(biz, h1, null, "확인했습니다");
        comments.create(biz, h1, null, "하나 더");
        comments.create(ba, h1, null, "BA 답");

        TestResponse r = admin.get(usage(p));
        assertThat(r.status()).isEqualTo(200);
        JsonNode u = r.json();
        assertThat(u.path("from").asString()).isEqualTo("2031-05-17");
        assertThat(u.path("to").asString()).isEqualTo("2031-06-15");

        SoftAssertions softly = new SoftAssertions();
        softly.assertThat(lines(u.path("activeUsers"), "day", "role", "count")).as("metric 1: active users by day and role")
                .containsExactlyInAnyOrder("2031-06-01 ADMIN 1", "2031-06-01 BA 1", "2031-06-01 DEV 1", "2031-06-01 BUSINESS 1",
                        "2031-06-15 ADMIN 1", "2031-06-15 BA 1", "2031-06-15 BUSINESS 1");
        Map<Role, JsonNode> after = accounts(u);
        for (Role role : List.of(Role.BA, Role.DEV, Role.BUSINESS)) {
            softly.assertThat(count(after, role, "accounts") - count(accountsBefore, role, "accounts")).as("%s accounts", role).isEqualTo(1);
            softly.assertThat(count(after, role, "neverSignedIn") - count(accountsBefore, role, "neverSignedIn")).as("%s never", role).isZero();
        }
        softly.assertThat(count(after, Role.VIEWER, "accounts") - count(accountsBefore, Role.VIEWER, "accounts")).isEqualTo(1);
        softly.assertThat(count(after, Role.VIEWER, "neverSignedIn") - count(accountsBefore, Role.VIEWER, "neverSignedIn"))
                .as("metric 1: a user who never signed in").isEqualTo(1);

        softly.assertThat(lines(u.path("created"), "day", "role", "type", "written", "imported")).as("metric 2: items created by day, role and type")
                .containsExactlyInAnyOrder("2031-05-17 BUSINESS BIZ_REQ 1 0", "2031-06-01 BUSINESS BIZ_REQ 2 0", "2031-06-01 ADMIN BIZ_REQ 0 3",
                        "2031-06-15 BA GOAL 1 0", "2031-06-15 BA BA_REQ 2 0", "2031-06-15 DEV SCREEN 1 0", "2031-06-15 ADMIN GOAL 1 0");
        long written = 0, imported = 0;
        for (JsonNode x : u.path("created")) {
            if (!x.path("type").asString().equals("BIZ_REQ")) continue;
            written += x.path("written").asLong();
            imported += x.path("imported").asLong();
        }
        softly.assertThat(List.of(written, imported)).as("metric 3: 현업 요구사항 written in req, imported").containsExactly(3L, 3L);

        softly.assertThat(lines(u.path("comments"), "day", "role", "count")).as("metric 4: comments by day and role")
                .containsExactlyInAnyOrder("2031-06-15 BUSINESS 2", "2031-06-15 BA 1");

        softly.assertThat(lines(u.path("biz"), "bizId", "code", "name", "items", "undocumented", "lastActivity", "assigned")).as("metric 5: per 업무")
                .containsExactly(a + " UA 가업무 7 2 " + commented + " 2", b + " UB 나업무 3 1 " + D1 + " 0", c + " UC 다업무 0 0 null 0",
                        "null null null 1 0 " + D2 + " 0");
        softly.assertThat(lines(u.path("bizActive"), "day", "bizId", "count")).as("who signed in, per 업무 they are assigned to")
                .containsExactlyInAnyOrder("2031-06-01 " + a + " 2", "2031-06-01 null 2", "2031-06-15 " + a + " 1", "2031-06-15 null 2");

        softly.assertThat(u.has("confirmResponseTime")).as("확인 응답 시간 has its slot").isTrue();
        softly.assertThat(u.path("confirmResponseTime").isNull()).isTrue();
        softly.assertAll();
    }

    /** K4: moving someone to another 업무 leaves the days before as they were: a day counts under that day's 업무. */
    @Test
    void aDaysSignInsCountUnderThe업무TheyHadThatDay() {
        clock.set(MOVED_FROM);
        TestSession admin = admin();
        long p = projects.createProject("U" + UUID.randomUUID().toString().substring(0, 8), "옮긴 사람", null);
        long a = projects.createBiz(p, "UA", "가업무").id();
        long b = projects.createBiz(p, "UB", "나업무").id();
        String moved = uniqueLogin();
        createUser(moved, Role.BUSINESS);
        assign(admin, moved, a);
        login(moved).get("/api/projects");

        clock.set(MOVED_TO);
        assign(admin, moved, b);
        login(moved).get("/api/projects");

        List<String> active = lines(admin.get(usage(p)).json().path("bizActive"), "day", "bizId", "count");
        assertThat(active.stream().filter(l -> !l.contains(" null ")).toList()).as("people of no 업무 of the project aside")
                .containsExactlyInAnyOrder("2031-08-01 " + a + " 1", "2031-08-10 " + b + " 1");
    }

    @Test
    void onlyAnAdminReadsIt() {
        long p = jdbc.sql("select min(id) from project").query(Long.class).single();
        for (Role role : new Role[] {Role.BA, Role.DEV, Role.BUSINESS, Role.VIEWER}) {
            assertThat(user(role).get(usage(p)).status()).as(role.name()).isEqualTo(403);
        }
    }

    private static String usage(long p) {
        return "/api/admin/projects/" + p + "/usage";
    }

    private static List<String> lines(JsonNode rows, String... keys) {
        List<String> out = new ArrayList<>();
        for (JsonNode row : rows) {
            List<String> cells = new ArrayList<>();
            for (String k : keys) {
                JsonNode v = row.path(k);
                cells.add(v.isNull() ? "null" : k.equals("lastActivity") ? Instant.parse(v.asString()).toString() : v.asString());
            }
            out.add(String.join(" ", cells));
        }
        return out;
    }

    private static Map<Role, JsonNode> accounts(JsonNode usage) {
        Map<Role, JsonNode> m = new HashMap<>();
        for (JsonNode x : usage.path("accounts")) m.put(Role.valueOf(x.path("role").asString()), x);
        return m;
    }

    private static long count(Map<Role, JsonNode> accounts, Role role, String key) {
        JsonNode x = accounts.get(role);
        return x == null ? 0 : x.path(key).asLong();
    }

    private UserPrincipal principal(String login) {
        return directory.principal(jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single());
    }

    private void assign(TestSession admin, String login, long biz) {
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        assertThat(admin.put("/api/admin/users/" + id + "/biz", Map.of("bizIds", List.of(biz))).status()).isEqualTo(200);
    }

    private TestSession login(String login) {
        TestSession s = anon();
        assertThat(s.post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(200);
        return s;
    }

    private BatchResult apply(UserPrincipal u, long p, Batch batch) {
        BatchResult r = items.apply(u, p, batch);
        assertThat(r.rejected()).isEmpty();
        return r;
    }

    private long create(UserPrincipal u, long p, ItemType type, Map<String, Object> values) {
        return apply(u, p, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()))
                .createdIds().getFirst();
    }

    /** Three 현업 요구사항 into one 업무 through the Excel import, one of them with no 내용. */
    private void importBizReqs(UserPrincipal u, long p, String biz) {
        var out = new ByteArrayOutputStream();
        try {
            Workbook wb = new Workbook(out, "req-test", "1.0");
            Worksheet ws = wb.newWorksheet("Sheet1");
            String[][] rows = {{"요구사항명", "내용"}, {"가져온 하나", "내용"}, {"가져온 둘", "내용"}, {"가져온 셋", null}};
            for (int r = 0; r < rows.length; r++) {
                for (int col = 0; col < 2; col++) if (rows[r][col] != null) ws.value(r, col, rows[r][col]);
            }
            wb.finish();
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
        var file = new MockMultipartFile("file", "현업.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", out.toByteArray());
        UUID id = imports.upload(u, p, ItemType.BIZ_REQ, file).importId();
        var request = new ImportRequest(0, 1, 2, ItemType.BIZ_REQ, List.of(new ColumnMap(0, "name"), new ColumnMap(1, "fields.content")), false,
                true, Map.of("biz", biz), null, null);
        assertThat(imports.commit(u, id, request).summary().create()).isEqualTo(3);
    }
}
