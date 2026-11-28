package req.impact;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.Lane;
import req.change.LaneHandler;
import req.change.RecordingLanes;
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.item.HistoryService;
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

/**
 * P5a and O7: the IMPACT notes one change writes (one per owner and source, with the owner's open flags from it), and the
 * bell's 영향확인 대기 with its 확인 per source.
 */
class ImpactNotesTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(10);

    @Autowired ImpactReactor reactor;
    @Autowired ItemService items;
    @Autowired HistoryService history;
    @Autowired LinkService links;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired ApplicationContext context;

    private UserPrincipal admin;
    private UserPrincipal ba;
    private UserPrincipal dev;
    private UserPrincipal dev2;
    private long p;

    /** One notification row as the tests compare them. */
    record N(String kind, long item, long actor, int count, boolean read) {}

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("M" + UUID.randomUUID().toString().substring(0, 8), "영향 알림", null);
        long mg = projects.createBiz(p, "MG", "증거금").id();
        ba = person(Role.BA, mg);
        dev = person(Role.DEV, mg);
        dev2 = person(Role.DEV, mg);
        drain();
    }

    private UserPrincipal person(Role role, Long... biz) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        if (biz.length > 0) projects.assignBiz(id, Set.of(biz));
        directory.invalidate(id);
        return directory.principal(id);
    }

    private TestSession session(UserPrincipal u) {
        TestSession s = anon();
        assertThat(s.post("/api/auth/login", Map.of("login", u.login(), "password", PW)).status()).isEqualTo(200);
        return s;
    }

    private long table(String name) {
        return creates(ItemType.TABLE, 1, name, Map.of("origin", "NEW")).getFirst();
    }

    /** {@code n} items of the type, named {@code name 0..n-1}, with the extra values. */
    private List<Long> creates(ItemType type, int n, String name, Map<String, Object> more) {
        List<NewItem> news = IntStream.range(0, n).mapToObj(i -> {
            Map<String, Object> values = new HashMap<>(Map.of("name", name + " " + i, "biz", "MG"));
            values.putAll(more);
            return new NewItem(type, null, null, values);
        }).toList();
        BatchResult r = items.apply(admin, p, new Batch(news, List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds();
    }

    /** {@code n} programs owned by {@code owner} (null: nobody) that use each table. */
    private List<Long> programs(int n, UserPrincipal owner, long... tables) {
        Map<String, Object> more = owner == null ? Map.of() : Map.of("owner", owner.id());
        List<Long> ids = creates(ItemType.PROGRAM, n, "프로그램 " + (owner == null ? "-" : owner.login()), more);
        for (long id : ids) for (long t : tables) links.add(admin, LinkType.USES, id, t, Map.of());
        return ids;
    }

    private void rename(UserPrincipal u, long id) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(u, p, new Batch(List.of(), List.of(new FieldEdit(id, "name", "고친 이름 " + UUID.randomUUID().toString().substring(0, 6))),
                List.of(), List.of(), List.of())).rejected()).isEmpty();
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, reactor).drainNow();
    }

    private List<N> notes(UserPrincipal u) {
        return jdbc.sql("select kind, item_id, actor_id, count, read_at is not null from notification where user_id = ? and project_id = ? order by id")
                .param(u.id()).param(p)
                .query((rs, n) -> new N(rs.getString(1), rs.getLong(2), rs.getLong(3), rs.getInt(4), rs.getBoolean(5)))
                .list();
    }

    private Set<Long> sourcesOf(long item) {
        return Set.copyOf(jdbc.sql("select source_id from impact_flag where item_id = ?").param(item).query(Long.class).list());
    }

    private static List<JsonNode> list(JsonNode array) {
        List<JsonNode> out = new ArrayList<>();
        array.forEach(out::add);
        return out;
    }

    private String code(long id) {
        return jdbc.sql("select code from item where id = ?").param(id).query(String.class).single();
    }

    @Test
    void theOwnerOfAChangedTableWhoseProgramsUseItIsToldOnce() {
        long t = creates(ItemType.TABLE, 1, "허브 테이블", Map.of("origin", "NEW", "owner", dev.id())).getFirst();
        programs(5, dev, t);
        LaneHandler notify = context.getBeansOfType(LaneHandler.class).values().stream().filter(h -> h.lane() == Lane.NOTIFY).findFirst().orElseThrow();
        RecordingLanes.with(context, reactor, notify).drainNow();
        jdbc.sql("update notification set read_at = now() where user_id = ?").param(dev.id()).update();

        rename(ba, t);
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, reactor, notify).drainNow();
        assertThat(notes(dev).stream().filter(n -> !n.read()).toList()).as("one change, one note").containsExactly(new N("IMPACT", t, ba.id(), 5, false));
        JsonNode first = session(dev).get("/api/projects/" + p + "/notifications").json().path("items").get(0);
        assertThat(first.path("summary").asString()).isEqualTo(code(t) + "의 이름이 바뀌었습니다. 내 항목 5개를 다시 보세요");
        assertThat(first.path("changes").asString()).startsWith("이름: 허브 테이블 0 → 고친 이름");
    }

    @Test
    void aChangeThatFlags37OfAUsersItemsMakesOneRowWithTheirCountAndOnePush() {
        long t = table("허브 테이블");
        programs(37, dev, t);
        programs(3, dev2, t);
        programs(2, null, t);
        programs(1, ba, t);
        drain();

        TestSession s = session(dev);
        try (TestWs ws = s.ws()) {
            ws.send(Map.of("t", "hello", "build", "dev"));
            ws.poll("hello", WAIT);
            rename(ba, t);
            drain();
            ws.send(Map.of("t", "ping"));
            ws.poll("pong", WAIT);
            List<JsonNode> pushes = ws.inbox().stream().filter(m -> m.path("t").asString().equals("inbox")).toList();
            assertThat(pushes).as("one push for 37 flags").hasSize(1);
            assertThat(pushes.getFirst().path("project").asLong()).isEqualTo(p);
            assertThat(pushes.getFirst().path("unread").asInt()).isEqualTo(1);
        }
        assertThat(notes(dev)).containsExactly(new N("IMPACT", t, ba.id(), 37, false));
        assertThat(notes(dev2)).containsExactly(new N("IMPACT", t, ba.id(), 3, false));
        assertThat(notes(ba)).as("the actor's own program").isEmpty();

        JsonNode first = s.get("/api/projects/" + p + "/notifications").json().path("items").get(0);
        assertThat(first.path("summary").asString()).isEqualTo(code(t) + "의 이름이 바뀌었습니다. 내 항목 37개를 다시 보세요");
        assertThat(first.path("opens").asString()).isEqualTo("recheck");
        assertThat(first.path("item").path("id").asLong()).isEqualTo(t);
    }

    @Test
    void aSecondChangeOfTheSourceWhileUnreadUpdatesThatRow_afterReadANewRowStarts() {
        long t = table("테이블");
        programs(37, dev, t);
        drain();
        rename(ba, t);
        drain();

        programs(3, dev, t);
        rename(admin, t);
        drain();
        assertThat(notes(dev)).containsExactly(new N("IMPACT", t, admin.id(), 40, false));

        long id = jdbc.sql("select id from notification where user_id = ? and project_id = ?").param(dev.id()).param(p).query(Long.class).single();
        assertThat(session(dev).post("/api/notifications/" + id + "/read", Map.of()).status()).isEqualTo(204);
        rename(ba, t);
        drain();
        assertThat(notes(dev)).containsExactly(new N("IMPACT", t, admin.id(), 40, true), new N("IMPACT", t, ba.id(), 40, false));
    }

    @Test
    void theBellGroupsMyFlaggedItemsBySource_andItsConfirmClearsOnlyThatSourcesFlagsOnMyItems() {
        long first = table("첫 테이블");
        long second = table("둘째 테이블");
        List<Long> both = programs(1, dev, first, second);
        List<Long> onlyFirst = programs(2, dev, first);
        List<Long> others = programs(1, dev2, first);
        drain();
        rename(ba, first);
        rename(admin, second);
        drain();

        TestSession s = session(dev);
        JsonNode recheck = s.get("/api/projects/" + p + "/todo").json().path("recheck");
        assertThat(list(recheck)).extracting(g -> g.path("source").path("id").asLong(), g -> g.path("count").asInt(), g -> g.path("by").path("id").asLong())
                .as("newest flag first").containsExactly(org.assertj.core.groups.Tuple.tuple(second, 1, admin.id()),
                        org.assertj.core.groups.Tuple.tuple(first, 3, ba.id()));
        List<Long> firstItems = list(recheck.get(1).path("items")).stream().map(i -> i.path("id").asLong()).toList();
        assertThat(firstItems).containsExactlyInAnyOrder(both.getFirst(), onlyFirst.get(0), onlyFirst.get(1));

        TestResponse ack = s.post("/api/impact/sources/" + first + "/ack", Map.of());
        assertThat(ack.status()).isEqualTo(200);
        assertThat(ack.json().path("cleared").asInt()).isEqualTo(3);
        assertThat(sourcesOf(both.getFirst())).as("the other source's flag stays").containsExactly(second);
        assertThat(sourcesOf(onlyFirst.getFirst())).isEmpty();
        assertThat(sourcesOf(others.getFirst())).as("dev2's item is not dev's to clear here").containsExactly(first);
        assertThat(history.list(onlyFirst.getFirst()).getLast().field()).as("an EVENT row says which flags went").isEqualTo("impact");

        assertThat(list(s.get("/api/projects/" + p + "/todo").json().path("recheck"))).extracting(g -> g.path("source").path("id").asLong())
                .containsExactly(second);
        assertThat(notes(dev)).as("the note of the cleared source is read")
                .containsExactlyInAnyOrder(new N("IMPACT", first, ba.id(), 3, true), new N("IMPACT", second, admin.id(), 1, false));

        assertThat(admin().post("/api/impact/sources/" + first + "/ack", Map.of()).json().path("cleared").asInt())
                .as("an admin may clear any item, but the bell's 확인 clears only the admin's own").isZero();
        assertThat(sourcesOf(others.getFirst())).containsExactly(first);
    }

    @Test
    void anItemsConfirmRecountsItsOwnersNote_theLastOneReadsIt() {
        long t = table("테이블");
        List<Long> mine = programs(2, dev, t);
        drain();
        rename(ba, t);
        drain();
        TestSession s = session(dev);

        assertThat(s.post("/api/items/" + mine.get(0) + "/impact/ack", Map.of()).status()).isEqualTo(200);
        assertThat(notes(dev)).containsExactly(new N("IMPACT", t, ba.id(), 1, false));
        assertThat(admin().post("/api/items/" + mine.get(1) + "/impact/ack", Map.of()).status()).as("someone else clears it").isEqualTo(200);
        assertThat(notes(dev)).containsExactly(new N("IMPACT", t, ba.id(), 1, true));
        assertThat(s.get("/api/projects/" + p + "/notifications/unread").json().path("unread").asInt()).isZero();
    }
}
