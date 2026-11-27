package req.impact;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.time.Duration;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.RecordingLanes;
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
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestWs;
import tools.jackson.databind.JsonNode;

/** 확인 of an item's 영향확인 flags: who may, what it clears, and what it tells the lists and the 이력. */
class ImpactServiceTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(10);

    @Autowired ImpactReactor reactor;
    @Autowired ImpactService impact;
    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired ApplicationContext context;

    private UserPrincipal admin;
    private long p;
    private long mg;
    private long program;
    private long table;
    private long other;

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("C" + UUID.randomUUID().toString().substring(0, 8), "영향 확인", null);
        mg = projects.createBiz(p, "MG", "증거금").id();
        program = item(ItemType.PROGRAM, "프로그램", "CURRENT");
        table = item(ItemType.TABLE, "고객 테이블", "NEW");
        other = item(ItemType.TABLE, "계좌 테이블", "NEW");
        links.add(admin, LinkType.USES, program, table, Map.of());
        links.add(admin, LinkType.USES, program, other, Map.of());
        drain();
    }

    private String login(Role role, Long... biz) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = id(login);
        if (biz.length > 0) projects.assignBiz(id, Set.of(biz));
        directory.invalidate(id);
        return login;
    }

    private long id(String login) {
        return jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
    }

    private TestSession session(String login) {
        TestSession s = anon();
        assertThat(s.post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(200);
        return s;
    }

    private long item(ItemType type, String name, String origin) {
        Map<String, Object> values = new HashMap<>(Map.of("name", name, "biz", "MG"));
        if (origin != null) values.put("origin", origin);
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void edit(UserPrincipal u, long id, String field, Object value) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(u, p, new Batch(List.of(), List.of(new FieldEdit(id, field, value)), List.of(), List.of(), List.of())).rejected())
                .isEmpty();
    }

    private void drain() {
        RecordingLanes.with(context, reactor).drainNow();
    }

    /** The program flagged by both tables, the second change the newer. */
    private void flagTwice() {
        String n = UUID.randomUUID().toString().substring(0, 4);
        edit(admin, table, "name", "고객 테이블 " + n);
        edit(admin, other, "name", "계좌 테이블 " + n);
        drain();
        assertThat(impact.count(program)).isEqualTo(2);
    }

    @Test
    void theOwnerAnyoneWhoMayEditItOrAnAdminMayClear() {
        String owner = login(Role.VIEWER);
        String assigned = login(Role.DEV, mg);
        String stranger = login(Role.DEV);
        String viewer = login(Role.VIEWER);
        edit(admin, program, "owner", id(owner));

        for (String refused : List.of(stranger, viewer)) {
            flagTwice();
            TestResponse r = session(refused).post("/api/items/" + program + "/impact/ack", Map.of());
            assertThat(r.status()).as(refused).isEqualTo(403);
            assertThat(impact.count(program)).isEqualTo(2);
            JsonNode view = session(refused).get("/api/items/" + program + "/flow").json().path("impact");
            assertThat(view.path("canAck").asBoolean()).isFalse();
            assertThat(view.path("reasons")).hasSize(2);
        }
        for (String allowed : List.of(owner, assigned, "admin")) {
            flagTwice();
            TestSession s = allowed.equals("admin") ? admin() : session(allowed);
            assertThat(s.get("/api/items/" + program + "/flow").json().path("impact").path("canAck").asBoolean()).as(allowed).isTrue();
            TestResponse r = s.post("/api/items/" + program + "/impact/ack", Map.of());
            assertThat(r.status()).as(allowed).isEqualTo(200);
            assertThat(r.json().path("reasons")).isEmpty();
            assertThat(impact.count(program)).isZero();
        }
        assertThat(admin().post("/api/items/999999999/impact/ack", Map.of()).status()).isEqualTo(404);
    }

    private int summaries(long source) {
        return jdbc.sql("select count(*) from impact_summary where source_id = ?").param(source).query(Integer.class).single();
    }

    @Test
    void aSummaryGoesWithTheLastFlagThatKeptIt() {
        String dev = login(Role.DEV, mg);
        UserPrincipal owner = directory.principal(id(dev));
        long second = item(ItemType.PROGRAM, "프로그램 2", "CURRENT");
        links.add(admin, LinkType.USES, second, table, Map.of());
        edit(admin, second, "owner", id(dev));
        drain();

        edit(admin, table, "name", "고객 테이블 하나");
        drain();
        assertThat(summaries(table)).isEqualTo(1);
        impact.acknowledge(admin, program);
        assertThat(summaries(table)).as("the other 프로그램's flag keeps it").isEqualTo(1);
        impact.acknowledge(admin, second);
        assertThat(summaries(table)).as("after the item's 확인").isZero();

        edit(admin, table, "name", "고객 테이블 둘");
        drain();
        impact.acknowledge(admin, program);
        assertThat(impact.acknowledgeSource(owner, table).cleared()).isEqualTo(1);
        assertThat(summaries(table)).as("after the group's 확인").isZero();

        edit(admin, table, "name", "고객 테이블 셋");
        drain();
        impact.acknowledge(admin, program);
        String kind = jdbc.sql("select kind from impact_summary where source_id = ?").param(table).query(String.class).single();
        assertThat(impact.acknowledgeKind(owner, second, kind).cleared()).isEqualTo(1);
        assertThat(summaries(table)).as("after 같은 내용 모두 확인").isZero();
    }

    @Test
    void aSummaryAPassIsKeepingIsNotDroppedBy확인() throws Exception {
        edit(admin, table, "name", "고객 테이블 넷");
        drain();
        long rev = jdbc.sql("select summary_rev from impact_flag where item_id = ? and source_id = ?").param(program).param(table)
                .query(Long.class).single();
        long next = item(ItemType.SCREEN, "화면", "CURRENT");
        DataSource ds = context.getBean(DataSource.class);
        try (Connection pass = ds.getConnection()) {
            pass.setAutoCommit(false);
            try (var keep = pass.prepareStatement("""
                    insert into impact_summary (rev, source_id, summary, said, kind) select rev, source_id, summary, said, kind
                    from impact_summary where rev = ? on conflict (rev) do update set source_id = impact_summary.source_id""")) {
                keep.setLong(1, rev);
                keep.executeUpdate();
            }
            try (var flag = pass.prepareStatement("""
                    insert into impact_flag (item_id, source_id, project_id, item_type, actor_id, at, summary_rev)
                    values (?, ?, ?, 'SCREEN', ?, now(), ?)""")) {
                flag.setLong(1, next);
                flag.setLong(2, table);
                flag.setLong(3, p);
                flag.setLong(4, admin.id());
                flag.setLong(5, rev);
                flag.executeUpdate();
            }
            impact.acknowledge(admin, program);
            pass.commit();
        }
        assertThat(jdbc.sql("select count(*) from impact_summary where rev = ?").param(rev).query(Integer.class).single())
                .as("the summary the pass's flag keeps").isEqualTo(1);
        impact.acknowledge(admin, next);
        assertThat(summaries(table)).isZero();
    }

    @Test
    void confirmClearsEveryFlagOfTheItemAndSaysSo() {
        long column = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.TABLE_COLUMN, table, null, Map.of("name", "컬럼"))),
                List.of(), List.of(), List.of(), List.of())).createdIds().getFirst();
        long ba = item(ItemType.BA_REQ, "BA", null);
        links.add(admin, LinkType.REQ_ITEM, ba, column, Map.of());
        drain();
        edit(admin, ba, "name", "BA 2");
        flagTwice();

        TestSession s = admin();
        JsonNode reasons = s.get("/api/items/" + program + "/flow").json().path("impact").path("reasons");
        assertThat(reasons).hasSize(2);
        assertThat(reasons.get(0).path("source").path("id").asLong()).as("the newest first").isEqualTo(other);
        assertThat(reasons.get(0).path("source").path("code").asString())
                .isEqualTo(jdbc.sql("select code from item where id = ?").param(other).query(String.class).single());
        assertThat(reasons.get(0).path("by").path("name").asString()).isEqualTo(admin.displayName());
        assertThat(reasons.get(1).path("source").path("id").asLong()).isEqualTo(table);
        String codes = jdbc.sql("select string_agg(code, ',' order by code) from item where id in (?, ?)").param(table).param(other)
                .query(String.class).single();

        try (TestWs ws = s.ws()) {
            ws.send(Map.of("t", "hello", "build", "dev"));
            ws.poll("hello", WAIT);
            var sub = new LinkedHashMap<String, Object>();
            sub.put("t", "sub");
            sub.put("project", p);
            sub.put("type", "PROGRAM");
            sub.put("parent", null);
            ws.send(sub);
            ws.send(Map.of("t", "ping"));
            ws.poll("pong", WAIT);

            clock.advance(Duration.ofSeconds(1));
            ImpactView v = impact.acknowledge(admin, program);
            assertThat(v.reasons()).isEmpty();
            JsonNode m = ws.poll("impact", WAIT);
            assertThat(m.path("counts").path(String.valueOf(program)).asInt()).isZero();
        }
        assertThat(impact.count(program)).isZero();
        assertThat(impact.count(column)).as("another item's flags stay").isEqualTo(1);
        assertThat(s.get("/api/projects/" + p + "/items?type=PROGRAM").json().path("impactCounts").has(String.valueOf(program))).isFalse();

        JsonNode history = s.get("/api/items/" + program + "/history").json();
        JsonNode event = null;
        for (JsonNode h : history) if ("EVENT".equals(h.path("op").asString())) event = h;
        assertThat(event).isNotNull();
        assertThat(event.path("field").asString()).isEqualTo("impact");
        List<String> sources = new java.util.ArrayList<>();
        for (JsonNode c : event.path("oldValue").path("sources")) sources.add(c.asString());
        assertThat(String.join(",", sources)).isEqualTo(codes);

        ImpactView again = impact.acknowledge(admin, program);
        assertThat(again.reasons()).isEmpty();
        long events = 0;
        for (JsonNode h : s.get("/api/items/" + program + "/history").json()) if ("EVENT".equals(h.path("op").asString())) events++;
        assertThat(events).as("nothing to clear writes nothing").isEqualTo(1);
    }
}
