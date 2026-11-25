package req.impact;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.Cause;
import req.change.Change;
import req.change.LaneHandler;
import req.change.Origin;
import req.change.Queued;
import req.change.RecordingLanes;
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.inbox.Inbox;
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
 * 영향확인 flags (P4, P4a, O3, O7), drained the way the IMPACT lane runs them: what one change of a source flags, and
 * what it does not.
 */
class ImpactReactorTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(10);

    @Autowired ImpactReactor reactor;
    @Autowired ImpactRepository repo;
    @Autowired Inbox inbox;
    @Autowired ApplicationEventPublisher events;
    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired ApplicationContext context;
    @Autowired PlatformTransactionManager txManager;

    private UserPrincipal admin;
    private UserPrincipal dev;
    private long p;

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("I" + UUID.randomUUID().toString().substring(0, 8), "영향", null);
        long mg = projects.createBiz(p, "MG", "증거금").id();
        dev = person(Role.DEV, mg);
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

    private long item(ItemType type, String name, String origin) {
        Map<String, Object> values = new HashMap<>(Map.of("name", name, "biz", "MG"));
        if (origin != null) values.put("origin", origin);
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private long requirement(ItemType type, String name) {
        return item(type, name, null);
    }

    private long fresh(ItemType type, String name) {
        return item(type, name, "NEW");
    }

    private long current(ItemType type, String name) {
        return item(type, name, "CURRENT");
    }

    private long child(long parent, ItemType type, String name) {
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(type, parent, null, Map.of("name", name))), List.of(), List.of(),
                List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void link(LinkType type, long from, long to) {
        links.add(admin, type, from, to, Map.of());
    }

    private void rename(UserPrincipal u, long id, String name) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(u, p, new Batch(List.of(), List.of(new FieldEdit(id, "name", name)), List.of(), List.of(), List.of())).rejected())
                .isEmpty();
    }

    private void rename(long id) {
        rename(admin, id, "고친 이름 " + UUID.randomUUID().toString().substring(0, 4));
    }

    private void delete(long id) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of())).rejected()).isEmpty();
    }

    private void drain() {
        drain(reactor);
    }

    private void drain(LaneHandler impact) {
        RecordingLanes.with(context, impact).drainNow();
    }

    private ImpactReactor hops(int n) {
        return new ImpactReactor(repo, inbox, events, n);
    }

    /** The items each source flagged, by source. */
    private Map<Long, Set<Long>> flags() {
        Map<Long, Set<Long>> out = new LinkedHashMap<>();
        jdbc.sql("select source_id, item_id from impact_flag where project_id = ? order by source_id, item_id").param(p).query(rs -> {
            out.computeIfAbsent(rs.getLong(1), k -> new java.util.TreeSet<>()).add(rs.getLong(2));
        });
        return out;
    }

    private void clearFlags() {
        jdbc.sql("delete from impact_flag where project_id = ?").param(p).update();
    }

    private record Row(long actorId, Instant at) {}

    private Row row(long itemId, long sourceId) {
        return jdbc.sql("select actor_id, at from impact_flag where item_id = ? and source_id = ?").param(itemId).param(sourceId)
                .query((rs, n) -> new Row(rs.getLong(1), rs.getObject(2, java.time.OffsetDateTime.class).toInstant())).single();
    }

    // ---- directions

    @Test
    void requirementsFlagDownstreamAndUsesFlagsUpstream() {
        long goal = requirement(ItemType.GOAL, "목표");
        long biz = requirement(ItemType.BIZ_REQ, "현업");
        long ba = requirement(ItemType.BA_REQ, "BA");
        long screen = current(ItemType.SCREEN, "화면");
        long entity = fresh(ItemType.ENTITY, "엔터티");
        long table = current(ItemType.TABLE, "테이블");
        long program = fresh(ItemType.PROGRAM, "프로그램");
        long test = current(ItemType.UNIT_TEST, "단위테스트");
        long caller = current(ItemType.PROGRAM, "호출 프로그램");
        link(LinkType.GOAL_REQ, goal, biz);
        link(LinkType.REFINES, biz, ba);
        link(LinkType.REQ_ITEM, ba, screen);
        link(LinkType.MAPS, entity, table);
        link(LinkType.TESTS, program, test);
        link(LinkType.USES, caller, program);
        drain();

        for (long source : List.of(goal, biz, ba, entity, program)) rename(source);
        drain();
        assertThat(flags()).isEqualTo(Map.of(goal, Set.of(biz), biz, Set.of(ba), ba, Set.of(screen), entity, Set.of(table),
                program, Set.of(test, caller)));
    }

    @Test
    void usesDoesNotFlagWhatTheUserUsesAndErdRelationsFlagNothing() {
        long program = fresh(ItemType.PROGRAM, "프로그램");
        long table = fresh(ItemType.TABLE, "테이블");
        long related = fresh(ItemType.TABLE, "관계 테이블");
        link(LinkType.USES, program, table);
        link(LinkType.ERD_REL, table, related);
        drain();

        rename(program);
        drain();
        assertThat(flags()).isEmpty();

        rename(table);
        drain();
        assertThat(flags()).isEqualTo(Map.of(table, Set.of(program)));
    }

    // ---- how far

    @Test
    void theWalkStopsAtTheHopBound() {
        long table = fresh(ItemType.TABLE, "테이블");
        long program = current(ItemType.PROGRAM, "프로그램");
        long screen = current(ItemType.SCREEN, "화면");
        link(LinkType.USES, program, table);
        link(LinkType.USES, screen, program);
        drain();

        rename(table);
        drain();
        assertThat(flags()).as("one hop").isEqualTo(Map.of(table, Set.of(program)));

        clearFlags();
        rename(table);
        drain(hops(2));
        assertThat(flags()).as("two hops").isEqualTo(Map.of(table, Set.of(program, screen)));
    }

    @Test
    void aCurrentItemsEditFlagsNothingUntilABaRequirementNamesIt() {
        long table = current(ItemType.TABLE, "현행 테이블");
        long column = child(table, ItemType.TABLE_COLUMN, "컬럼");
        long program = current(ItemType.PROGRAM, "프로그램");
        link(LinkType.USES, program, table);
        drain();

        rename(table);
        rename(column);
        drain();
        assertThat(flags()).as("현행").isEmpty();

        long ba = requirement(ItemType.BA_REQ, "BA");
        link(LinkType.REQ_ITEM, ba, table);
        drain();
        rename(column);
        drain();
        assertThat(flags()).as("변경, judged by the parent").isEqualTo(Map.of(table, Set.of(program)));

        clearFlags();
        delete(ba);
        drain();
        clearFlags();
        rename(table);
        drain();
        assertThat(flags()).as("현행 again once the BA 요구사항 is deleted").isEmpty();
    }

    @Test
    void aChildSourceWalksFromItsParentAndFlagsNeither() {
        long table = fresh(ItemType.TABLE, "테이블");
        long column = child(table, ItemType.TABLE_COLUMN, "컬럼");
        long program = current(ItemType.PROGRAM, "프로그램");
        link(LinkType.USES, program, table);
        drain();

        rename(column);
        drain();
        assertThat(flags()).isEqualTo(Map.of(table, Set.of(program)));

        clearFlags();
        delete(column);
        drain();
        assertThat(flags()).as("a deleted child too").isEqualTo(Map.of(table, Set.of(program)));
    }

    @Test
    void aReachedChildIsFlaggedAndTheWalkGoesOnFromItsParentWithoutAHop() {
        long ba = requirement(ItemType.BA_REQ, "BA");
        long table = current(ItemType.TABLE, "테이블");
        long column = child(table, ItemType.TABLE_COLUMN, "컬럼");
        long program = current(ItemType.PROGRAM, "프로그램");
        link(LinkType.REQ_ITEM, ba, column);
        link(LinkType.USES, program, table);
        drain();

        rename(ba);
        drain();
        assertThat(flags()).as("one hop: the column, not its table").isEqualTo(Map.of(ba, Set.of(column)));

        clearFlags();
        rename(ba);
        drain(hops(2));
        assertThat(flags()).as("two hops: column, then the table's users; the step to the table is free")
                .isEqualTo(Map.of(ba, Set.of(column, program)));
    }

    // ---- deletes

    @Test
    void aDeletedSourceFlags() {
        long table = fresh(ItemType.TABLE, "테이블");
        long program = current(ItemType.PROGRAM, "프로그램");
        link(LinkType.USES, program, table);
        drain();

        delete(table);
        drain();
        assertThat(flags()).isEqualTo(Map.of(table, Set.of(program)));
    }

    @Test
    void aDeletedMiddleItemStopsTheWalk() {
        long table = fresh(ItemType.TABLE, "테이블");
        long program = current(ItemType.PROGRAM, "프로그램");
        long screen = current(ItemType.SCREEN, "화면");
        long other = current(ItemType.PROGRAM, "다른 프로그램");
        link(LinkType.USES, program, table);
        link(LinkType.USES, other, table);
        link(LinkType.USES, screen, program);
        drain();
        delete(program);
        drain();

        rename(table);
        drain(hops(2));
        assertThat(flags()).isEqualTo(Map.of(table, Set.of(other)));
    }

    // ---- repeats and order

    @Test
    void aRepeatRefreshesTheFlag() {
        long table = fresh(ItemType.TABLE, "테이블");
        long program = current(ItemType.PROGRAM, "프로그램");
        link(LinkType.USES, program, table);
        drain();

        rename(admin, table, "처음");
        Instant first = clock.instant();
        drain();
        assertThat(row(program, table)).isEqualTo(new Row(admin.id(), first));

        rename(dev, table, "다시");
        Instant second = clock.instant();
        drain();
        assertThat(flags()).isEqualTo(Map.of(table, Set.of(program)));
        assertThat(row(program, table)).isEqualTo(new Row(dev.id(), second));
    }

    /** The 주간 보고's 영향확인 발생: (actor, at) of each time a flag opened, oldest first. */
    private List<Row> raises(long itemId, long sourceId) {
        return jdbc.sql("select actor_id, at from impact_raise where item_id = ? and source_id = ? order by at")
                .param(itemId).param(sourceId)
                .query((rs, n) -> new Row(rs.getLong(1), rs.getObject(2, java.time.OffsetDateTime.class).toInstant())).list();
    }

    @Test
    void aFlagIsRecordedAsRaisedWhenItOpens_notWhenARepeatRefreshesIt_andAgainAfterItIsCleared() {
        long table = fresh(ItemType.TABLE, "테이블");
        long program = current(ItemType.PROGRAM, "프로그램");
        link(LinkType.USES, program, table);
        drain();

        rename(admin, table, "처음");
        Instant first = clock.instant();
        drain();
        rename(dev, table, "다시");
        drain();
        assertThat(raises(program, table)).as("raised once while open").containsExactly(new Row(admin.id(), first));

        clearFlags();
        rename(dev, table, "또");
        Instant again = clock.instant();
        drain();
        assertThat(raises(program, table)).containsExactly(new Row(admin.id(), first), new Row(dev.id(), again));
    }

    @Test
    void passesInEitherOrderKeepTheNewest() {
        long table = fresh(ItemType.TABLE, "테이블");
        long program = current(ItemType.PROGRAM, "프로그램");
        link(LinkType.USES, program, table);
        drain();
        Instant older = clock.instant().plusSeconds(10);
        Instant newer = older.plusSeconds(10);
        Queued byAdmin = new Queued(1, p, new Cause(admin.id(), Origin.USER, older), List.of(new Change.Content(table, ItemType.TABLE, null)));
        Queued byDev = new Queued(2, p, new Cause(dev.id(), Origin.USER, newer), List.of(new Change.Content(table, ItemType.TABLE, null)));
        TransactionTemplate tx = new TransactionTemplate(txManager);

        tx.executeWithoutResult(s -> reactor.handle(List.of(byDev)));
        tx.executeWithoutResult(s -> reactor.handle(List.of(byAdmin)));
        assertThat(row(program, table)).as("newer pass first").isEqualTo(new Row(dev.id(), newer));

        clearFlags();
        tx.executeWithoutResult(s -> reactor.handle(List.of(byAdmin)));
        tx.executeWithoutResult(s -> reactor.handle(List.of(byDev)));
        assertThat(row(program, table)).as("older pass first").isEqualTo(new Row(dev.id(), newer));

        clearFlags();
        tx.executeWithoutResult(s -> reactor.handle(List.of(byDev, byAdmin)));
        assertThat(row(program, table)).as("one pass").isEqualTo(new Row(dev.id(), newer));
    }

    // ---- what flags nothing

    @Test
    void statusOwnerLinkAttachmentAndCommentChangesFlagNothing() {
        long table = fresh(ItemType.TABLE, "테이블");
        long program = current(ItemType.PROGRAM, "프로그램");
        long another = current(ItemType.PROGRAM, "다른 프로그램");
        link(LinkType.USES, program, table);
        drain();

        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(table, "status", "검토중"), new FieldEdit(table, "owner", dev.id())),
                List.of(), List.of(), List.of())).rejected()).isEmpty();
        link(LinkType.USES, another, table);
        TestSession s = admin();
        assertThat(s.upload("/api/items/" + table + "/attachments", "file", "표.txt", "내용".getBytes()).status()).isEqualTo(200);
        assertThat(s.post("/api/items/" + table + "/comments", Map.of("body", "확인 부탁")).status()).isEqualTo(200);
        drain();
        assertThat(flags()).isEmpty();
    }

    // ---- where the flags show

    @Test
    void theListsTheMatrixAndTheSocketsSeeTheFlags() {
        long ba = requirement(ItemType.BA_REQ, "BA");
        long table = fresh(ItemType.TABLE, "테이블");
        long column = child(table, ItemType.TABLE_COLUMN, "컬럼");
        long program = current(ItemType.PROGRAM, "프로그램");
        link(LinkType.REQ_ITEM, ba, column);
        link(LinkType.USES, program, table);
        drain();
        TestSession s = admin();
        try (TestWs programs = s.ws(); TestWs columns = s.ws()) {
            for (TestWs ws : List.of(programs, columns)) {
                ws.send(Map.of("t", "hello", "build", "dev"));
                ws.poll("hello", WAIT);
            }
            sub(programs, ItemType.PROGRAM, null);
            sub(columns, ItemType.TABLE_COLUMN, table);

            rename(table);
            rename(ba);
            drain();
            JsonNode m = programs.poll("impact", WAIT);
            assertThat(m.path("project").asLong()).isEqualTo(p);
            assertThat(m.path("type").asString()).isEqualTo("PROGRAM");
            assertThat(m.path("counts").path(String.valueOf(program)).asInt()).isEqualTo(1);
            assertThat(m.path("counts").size()).isEqualTo(1);
            JsonNode c = columns.poll("impact", WAIT);
            assertThat(c.path("type").asString()).isEqualTo("TABLE_COLUMN");
            assertThat(c.path("counts").path(String.valueOf(column)).asInt()).isEqualTo(1);
        }

        TestResponse list = s.get("/api/projects/" + p + "/items?type=PROGRAM");
        assertThat(list.json().path("impactCounts").path(String.valueOf(program)).asInt()).isEqualTo(1);
        TestResponse kids = s.get("/api/projects/" + p + "/items?type=TABLE_COLUMN&parent=" + table);
        assertThat(kids.json().path("impactCounts").path(String.valueOf(column)).asInt()).isEqualTo(1);
        assertThat(s.get("/api/items/" + program + "/impact-count").json().path("count").asInt()).isEqualTo(1);

        JsonNode matrix = s.get("/api/projects/" + p + "/trace-matrix").json();
        JsonNode impact = null;
        for (JsonNode g : matrix.path("gaps")) if ("IMPACT".equals(g.path("gap").asString())) impact = g;
        assertThat(impact).isNotNull();
        List<Long> ids = new java.util.ArrayList<>();
        for (JsonNode id : impact.path("ids")) ids.add(id.asLong());
        assertThat(ids).containsExactlyInAnyOrder(program, column);
    }

    private void sub(TestWs ws, ItemType type, Long parent) {
        var m = new LinkedHashMap<String, Object>();
        m.put("t", "sub");
        m.put("project", p);
        m.put("type", type.name());
        m.put("parent", parent);
        ws.send(m);
        ws.send(Map.of("t", "ping"));
        ws.poll("pong", WAIT);
    }
}
