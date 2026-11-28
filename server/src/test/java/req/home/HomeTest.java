package req.home;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.LaneHandler;
import req.change.RecordingLanes;
import req.comment.CommentService;
import req.comment.RangeAnchor;
import req.flow.Action;
import req.flow.WorkflowService;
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
import tools.jackson.databind.JsonNode;

/** 내 할 일 over REST: each role's sections in its order, what each section counts and lists, 최근 본 항목 and 고정. */
class HomeTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired CommentService comments;
    @Autowired LinkService links;
    @Autowired WorkflowService workflow;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired List<LaneHandler> lanes;
    @Autowired ApplicationContext context;

    private long p;
    private long ha;
    private long hb;
    private UserPrincipal biz;
    private UserPrincipal biz2;
    private UserPrincipal ba;
    private UserPrincipal dev;
    private UserPrincipal viewer;
    private UserPrincipal admin;
    private final Map<Long, TestSession> sessions = new HashMap<>();

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        p = projects.createProject("H" + UUID.randomUUID().toString().substring(0, 8), "내 할 일", null);
        ha = projects.createBiz(p, "HA", "홈 가").id();
        hb = projects.createBiz(p, "HB", "홈 나").id();
        biz = person(Role.BUSINESS);
        biz2 = person(Role.BUSINESS);
        ba = person(Role.BA, ha);
        dev = person(Role.DEV, ha);
        viewer = person(Role.VIEWER);
        admin = person(Role.ADMIN);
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
        return sessions.computeIfAbsent(u.id(), id -> {
            TestSession s = anon();
            assertThat(s.post("/api/auth/login", Map.of("login", u.login(), "password", PW)).status()).isEqualTo(200);
            return s;
        });
    }

    private long create(UserPrincipal u, ItemType type, String biz, Map<String, Object> more) {
        Map<String, Object> values = new HashMap<>(Map.of("name", type.label() + " " + UUID.randomUUID().toString().substring(0, 4), "biz", biz));
        if (type.hasWorkflow()) values.put("fields.content", "요구 내용");
        values.putAll(more);
        clock.advance(Duration.ofSeconds(1));
        BatchResult r = items.apply(u, p, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private long create(UserPrincipal u, ItemType type) {
        return create(u, type, "HA", Map.of());
    }

    private void edit(UserPrincipal u, long id, String field, Object value) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(u, p, new Batch(List.of(), List.of(new FieldEdit(id, field, value)), List.of(), List.of(), List.of())).rejected())
                .isEmpty();
    }

    private void delete(long id) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(directory.principal(admin.id()), p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of())).rejected())
                .isEmpty();
    }

    private void act(UserPrincipal u, long id, Action a, String text) {
        clock.advance(Duration.ofSeconds(1));
        String status = jdbc.sql("select status from item where id = ? ").param(id).query(String.class).single();
        workflow.act(u, id, a, text, status, null);
        drain();
    }

    private void refines(long bizReq, long baReq) {
        links.add(admin, LinkType.REFINES, bizReq, baReq, Map.of());
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, lanes.toArray(LaneHandler[]::new)).drainNow();
    }

    private JsonNode home(UserPrincipal u) {
        TestResponse r = session(u).get("/api/projects/" + p + "/home");
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json().path("role").asString()).isEqualTo(u.role().name());
        return r.json();
    }

    private static List<String> keys(JsonNode home) {
        List<String> out = new ArrayList<>();
        home.path("sections").forEach(s -> out.add(s.path("key").asString()));
        return out;
    }

    private static JsonNode section(JsonNode home, String key) {
        for (JsonNode s : home.path("sections")) if (s.path("key").asString().equals(key)) return s;
        throw new AssertionError("no section " + key + " in " + keys(home));
    }

    private static List<Long> rowItems(JsonNode section) {
        List<Long> out = new ArrayList<>();
        section.path("rows").forEach(r -> out.add(r.path("item").path("id").asLong()));
        return out;
    }

    /** "TYPE status count" of each group, in order; a group by type alone reads "TYPE count". */
    private static List<String> groups(JsonNode section) {
        List<String> out = new ArrayList<>();
        section.path("groups").forEach(g -> out.add(g.path("type").asString() + (g.path("status").isNull() ? "" : " " + g.path("status").asString())
                + " " + g.path("count").asInt()));
        return out;
    }

    // ---- sections and order by role

    @Test
    void everyRoleReadsItsOwnSectionsInItsOwnOrder_andANewProjectsSectionsAreEmpty() {
        assertThat(keys(home(biz))).as("a 현업 has no 영향확인 to do").containsExactly("CONFIRM", "TO_ANSWER", "REJECTED", "MY_REQS", "RECENT");
        assertThat(keys(home(ba))).containsExactly("TO_ANALYZE", "REVISION", "TO_ANSWER", "MY_REQUESTS", "RECHECK", "MY_ITEMS", "UNDOCUMENTED",
                "RECENT");
        assertThat(keys(home(dev))).containsExactly("RECHECK", "TO_ANSWER", "MY_ITEMS", "UNDOCUMENTED", "RECENT");
        assertThat(keys(home(admin))).containsExactly("FEEDBACK", "TO_ANALYZE", "REVISION", "TO_ANSWER", "MY_REQUESTS", "RECHECK", "MY_ITEMS",
                "UNDOCUMENTED", "RECENT");
        assertThat(keys(home(viewer))).containsExactly("RECENT", "REQ_TOTALS");
        for (UserPrincipal u : List.of(biz, ba, dev, viewer)) {
            home(u).path("sections").forEach(s -> {
                assertThat(s.path("count").asInt()).as("%s of %s", s.path("key").asString(), u.role()).isZero();
                assertThat(s.path("rows")).isEmpty();
            });
        }
    }

    // ---- 답할 댓글

    @Test
    void toAnswerListsTheOpenThreadsOnItemsTheUserWroteOrOwnsWhoseLastWordIsSomeoneElses() {
        long req = create(biz, ItemType.BIZ_REQ);
        long other = create(biz2, ItemType.BIZ_REQ);
        long thread = comments.create(ba, req, null, "조회 기간은 " + "@[" + dev.displayName() + "](user:" + dev.id() + ")" + "와 정했나요?\n둘째 줄").id();
        comments.create(ba, other, null, "남의 요구사항에 단 질문").id();
        drain();

        JsonNode answer = section(home(biz), "TO_ANSWER");
        assertThat(answer.path("count").asInt()).isEqualTo(1);
        JsonNode row = answer.path("rows").get(0);
        assertThat(row.path("item").path("id").asLong()).isEqualTo(req);
        assertThat(row.path("by").path("id").asLong()).isEqualTo(ba.id());
        assertThat(row.path("note").asString()).isEqualTo("조회 기간은 @" + dev.displayName() + "와 정했나요?");
        assertThat(row.path("thread").asLong()).isEqualTo(thread);
        assertThat(section(home(ba), "TO_ANSWER").path("count").asInt()).as("the asker waits; it is not theirs to answer").isZero();
        assertThat(rowItems(section(home(dev), "TO_ANSWER"))).as("named on another's item: theirs to answer too").containsExactly(req);

        clock.advance(Duration.ofSeconds(1));
        comments.reply(biz, thread, "3개월입니다");
        drain();
        assertThat(section(home(biz), "TO_ANSWER").path("count").asInt()).as("answered").isZero();
        assertThat(section(home(ba), "TO_ANSWER").path("count").asInt()).as("the reply is in the asker's bell, not on their item").isZero();
        assertThat(rowItems(section(home(dev), "TO_ANSWER"))).as("someone else answered; the one named has not").containsExactly(req);

        clock.advance(Duration.ofSeconds(1));
        comments.reply(dev, thread, "네, 3개월로 정했습니다");
        drain();
        assertThat(section(home(dev), "TO_ANSWER").path("count").asInt()).as("the one named answered").isZero();
        assertThat(section(home(biz), "TO_ANSWER").path("count").asInt()).as("the last word is the 개발자's, on the 현업's item").isEqualTo(1);

        clock.advance(Duration.ofSeconds(1));
        comments.reply(ba, thread, "@[" + dev.displayName() + "](user:" + dev.id() + ") 12개월로 하면 어떨까요?");
        drain();
        assertThat(section(home(biz), "TO_ANSWER").path("count").asInt()).isEqualTo(1);
        assertThat(rowItems(section(home(dev), "TO_ANSWER"))).as("named again after answering").containsExactly(req);
        comments.resolve(ba, thread);
        assertThat(section(home(biz), "TO_ANSWER").path("count").asInt()).as("resolved").isZero();
        assertThat(section(home(dev), "TO_ANSWER").path("count").asInt()).as("resolved").isZero();

        long screen = create(ba, ItemType.SCREEN, "HA", Map.of("owner", ba.id()));
        long io = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.SCREEN_IO, screen, null, Map.of("name", "조회 기간"))), List.of(),
                List.of(), List.of(), List.of())).createdIds().getFirst();
        clock.advance(Duration.ofSeconds(1));
        comments.create(dev, io, null, "이 항목은 몇 자인가요?");
        drain();
        assertThat(section(home(ba), "TO_ANSWER").path("count").asInt()).as("a thread on a child of the BA's screen is its writer's").isZero();
        assertThat(rowItems(section(home(admin), "TO_ANSWER"))).containsExactly(io);

        clock.advance(Duration.ofSeconds(1));
        comments.createOnRange(dev, screen, new RangeAnchor(RangeAnchor.RANGE, "AAAA", "AAAA", "조회 기간"),
                "@[" + biz.displayName() + "](user:" + biz.id() + ") 이 문구가 맞나요?");
        drain();
        assertThat(section(home(biz), "TO_ANSWER").path("count").asInt()).as("named in a 문서's words: the bell's, not 답할 댓글").isZero();
        assertThat(rowItems(section(home(ba), "TO_ANSWER"))).as("on the BA's own 문서").containsExactly(screen);
    }

    // ---- 현업

    @Test
    void aBusinessUserSeesTheRequestWaitingOnThem_theirRejectedRequirementWithItsReason_andTheirRequirementsByStatus() {
        long analysed = create(biz, ItemType.BIZ_REQ);
        long rejected = create(biz, ItemType.BIZ_REQ);
        long draft = create(biz, ItemType.BIZ_REQ);
        create(biz2, ItemType.BIZ_REQ);
        act(biz, analysed, Action.SUBMIT, null);
        act(biz, rejected, Action.SUBMIT, null);
        long baReq = create(ba, ItemType.BA_REQ);
        refines(analysed, baReq);
        drain();
        act(ba, baReq, Action.REQUEST_CONFIRM, null);
        act(ba, rejected, Action.REJECT, "근거 자료가 없습니다");

        JsonNode h = home(biz);
        JsonNode confirm = section(h, "CONFIRM");
        assertThat(confirm.path("count").asInt()).isEqualTo(1);
        assertThat(rowItems(confirm)).containsExactly(baReq);
        assertThat(confirm.path("rows").get(0).path("by").path("id").asLong()).isEqualTo(ba.id());

        JsonNode back = section(h, "REJECTED");
        assertThat(back.path("count").asInt()).isEqualTo(1);
        assertThat(rowItems(back)).containsExactly(rejected);
        assertThat(back.path("rows").get(0).path("note").asString()).isEqualTo("근거 자료가 없습니다");
        assertThat(back.path("rows").get(0).path("by").path("name").asString()).isEqualTo(ba.displayName());

        JsonNode mine = section(h, "MY_REQS");
        assertThat(mine.path("count").asInt()).isEqualTo(3);
        assertThat(groups(mine)).containsExactly("BIZ_REQ 작성중 1", "BIZ_REQ 분석중 1", "BIZ_REQ 반려 1");
        assertThat(rowItems(mine)).as("every one of them, the newest change first").containsExactly(rejected, analysed, draft);
        assertThat(mine.path("rows").get(2).path("status").asString()).isEqualTo("작성중");
        assertThat(section(home(biz2), "MY_REQS").path("count").asInt()).as("only one's own").isEqualTo(1);
    }

    @Test
    void aBusinessUsersRequirementsComeWithTheir진행_theOneWhoseBaRequirementChangedLastFirst() {
        long older = create(biz, ItemType.BIZ_REQ);
        long newer = create(biz, ItemType.BIZ_REQ);
        act(biz, older, Action.SUBMIT, null);
        act(biz, newer, Action.SUBMIT, null);
        act(ba, older, Action.START_ANALYSIS, null);
        long asked = create(ba, ItemType.BA_REQ);
        long writing = create(ba, ItemType.BA_REQ);
        refines(older, asked);
        refines(older, writing);
        drain();
        act(ba, asked, Action.REQUEST_CONFIRM, null);
        act(ba, newer, Action.START_ANALYSIS, null);

        JsonNode mine = section(home(biz), "MY_REQS");
        assertThat(rowItems(mine)).containsExactly(newer, older);
        JsonNode progress = mine.path("rows").get(1).path("progress");
        assertThat(progress.path("status").asString()).isEqualTo("분석중");
        assertThat(progress.path("analyst").path("user").path("id").asLong()).isEqualTo(ba.id());
        assertThat(progress.path("analyst").path("since").isNull()).isFalse();
        List<String> counts = new ArrayList<>();
        progress.path("ba").forEach(c -> counts.add(c.path("status").asString() + " " + c.path("count").asInt()));
        assertThat(counts).containsExactlyInAnyOrder("작성중 1", "확인요청 1");

        clock.advance(Duration.ofMinutes(1));
        edit(ba, writing, "name", "고친 BA 요구사항");
        assertThat(rowItems(section(home(biz), "MY_REQS"))).as("its BA 요구사항 changed last").containsExactly(older, newer);
    }

    @Test
    void past500요구사항TheHomeSendsTheFirst500_andTheRestComeAPageAtATime() {
        List<NewItem> many = new ArrayList<>();
        for (int i = 0; i < 1_001; i++) many.add(new NewItem(ItemType.BIZ_REQ, null, null, Map.of("name", "많은 요구사항 " + i, "biz", "HA", "fields.content", "요구 내용")));
        BatchResult r = items.apply(biz, p, new Batch(many, List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();

        JsonNode mine = section(home(biz), "MY_REQS");
        assertThat(mine.path("count").asInt()).isEqualTo(1_001);
        List<Long> first = rowItems(mine);
        assertThat(first).hasSize(500);
        JsonNode second = session(biz).get("/api/projects/" + p + "/home/my-reqs?offset=500").json();
        JsonNode third = session(biz).get("/api/projects/" + p + "/home/my-reqs?offset=1000").json();
        assertThat(rowItems(second)).hasSize(500);
        assertThat(rowItems(third)).hasSize(1);
        assertThat(second.path("rows").get(0).path("progress").path("status").asString()).as("each row with its 진행").isEqualTo("작성중");
        Set<Long> all = new java.util.HashSet<>(first);
        all.addAll(rowItems(second));
        all.addAll(rowItems(third));
        assertThat(all).as("every one once").hasSize(1_001).containsExactlyInAnyOrderElementsOf(r.createdIds());
        assertThat(rowItems(session(biz2).get("/api/projects/" + p + "/home/my-reqs?offset=0").json())).as("only one's own").isEmpty();
    }

    // ---- BA and ADMIN

    @Test
    void aBaSeesWhatWasSubmittedInTheirBizOnly_whatCameBackForRewriting_andWhoStillHasToConfirm() {
        long inHa = create(biz, ItemType.BIZ_REQ, "HA", Map.of());
        long inHb = create(biz, ItemType.BIZ_REQ, "HB", Map.of());
        long gone = create(biz, ItemType.BIZ_REQ, "HA", Map.of());
        for (long id : List.of(inHa, inHb, gone)) act(biz, id, Action.SUBMIT, null);
        delete(gone);

        JsonNode analyse = section(home(ba), "TO_ANALYZE");
        assertThat(analyse.path("count").asInt()).as("its 업무 only, live only").isEqualTo(1);
        assertThat(rowItems(analyse)).containsExactly(inHa);
        assertThat(analyse.path("rows").get(0).path("by").path("id").asLong()).isEqualTo(biz.id());
        assertThat(rowItems(section(home(admin), "TO_ANALYZE"))).as("an ADMIN with no 업무: every 업무").containsExactly(inHb, inHa);

        long fromBiz = create(biz, ItemType.BIZ_REQ);
        long fromBiz2 = create(biz2, ItemType.BIZ_REQ);
        long revise = create(ba, ItemType.BA_REQ);
        refines(fromBiz, revise);
        long waiting = create(ba, ItemType.BA_REQ);
        refines(fromBiz, waiting);
        refines(fromBiz2, waiting);
        drain();
        act(ba, revise, Action.REQUEST_CONFIRM, null);
        act(biz, revise, Action.ASK_REVISION, "금액 단위를 원으로 적어 주세요");
        act(ba, waiting, Action.REQUEST_CONFIRM, null);
        act(biz, waiting, Action.CONFIRM, null);

        JsonNode h = home(ba);
        JsonNode revision = section(h, "REVISION");
        assertThat(revision.path("count").asInt()).isEqualTo(1);
        assertThat(rowItems(revision)).containsExactly(revise);
        assertThat(revision.path("rows").get(0).path("note").asString()).isEqualTo("금액 단위를 원으로 적어 주세요");
        assertThat(revision.path("rows").get(0).path("by").path("id").asLong()).isEqualTo(biz.id());

        JsonNode asked = section(h, "MY_REQUESTS");
        assertThat(asked.path("count").asInt()).as("the round that ended 보완요청 is not open").isEqualTo(1);
        assertThat(rowItems(asked)).containsExactly(waiting);
        assertThat(asked.path("rows").get(0).path("note").asString()).isEqualTo("확인 대기: " + biz2.displayName());

        act(ba, revise, Action.REQUEST_CONFIRM, null);
        assertThat(section(home(ba), "REVISION").path("count").asInt()).as("asked again").isZero();
    }

    @Test
    void anAdminReadsTheNewFeedbackCountFirst() {
        int before = section(home(admin), "FEEDBACK").path("count").asInt();
        assertThat(session(biz).post("/api/feedback", Map.of("projectId", p, "page", "/", "body", "홈이 좋아요")).status()).isEqualTo(200);
        assertThat(section(home(admin), "FEEDBACK").path("count").asInt()).isEqualTo(before + 1);
    }

    // ---- 문서화 미완료, 내 담당 항목, 영향확인 대기

    @Test
    void undocumentedCountsPerTypeTheUsersOwnLiveItemsThatMissARequiredField() {
        String owner = dev.login();
        long screen = create(ba, ItemType.SCREEN, "HA", Map.of("owner", owner));
        create(ba, ItemType.SCREEN, "HA", Map.of("owner", owner, "fields.screen_type", "조회", "fields.content", "조회 화면"));
        long program = create(ba, ItemType.PROGRAM, "HA", Map.of("owner", owner));
        long deleted = create(ba, ItemType.SCREEN, "HA", Map.of("owner", owner));
        delete(deleted);
        long othersScreen = create(ba, ItemType.SCREEN, "HA", Map.of("owner", ba.login()));

        JsonNode undocumented = section(home(dev), "UNDOCUMENTED");
        assertThat(undocumented.path("count").asInt()).isEqualTo(2);
        assertThat(groups(undocumented)).containsExactly("SCREEN 1", "PROGRAM 1");
        assertThat(rowItems(undocumented)).containsExactlyInAnyOrder(screen, program);
        assertThat(rowItems(section(home(ba), "UNDOCUMENTED"))).containsExactly(othersScreen);
    }

    @Test
    void myItemsCountsByTypeWithTheNewestAssignmentFirst_andRecheckCountsTheFlaggedItems() {
        long first = create(ba, ItemType.PROGRAM, "HA", Map.of("owner", dev.login()));
        long later = create(ba, ItemType.PROGRAM);
        long own = create(dev, ItemType.PROGRAM, "HA", Map.of("owner", dev.login()));
        long screen = create(dev, ItemType.SCREEN, "HA", Map.of("owner", dev.login()));
        long gone = create(ba, ItemType.SCREEN, "HA", Map.of("owner", dev.login()));
        edit(ba, later, "owner", dev.login());
        delete(gone);
        drain();

        JsonNode mine = section(home(dev), "MY_ITEMS");
        assertThat(mine.path("count").asInt()).isEqualTo(4);
        assertThat(groups(mine)).containsExactly("SCREEN 1", "PROGRAM 3");
        assertThat(rowItems(mine)).containsExactly(later, first, screen, own);
        assertThat(mine.path("rows").get(0).path("mark").asString()).isEqualTo("NEW");
        assertThat(mine.path("rows").get(0).path("by").path("id").asLong()).isEqualTo(ba.id());
        assertThat(mine.path("rows").get(1).path("mark").asString()).as("both counted in ba's one note").isEqualTo("NEW");
        assertThat(mine.path("rows").get(1).path("by").path("id").asLong()).isEqualTo(ba.id());
        assertThat(mine.path("rows").get(2).path("mark").isNull()).as("not assigned by someone else").isTrue();

        session(dev).post("/api/projects/" + p + "/notifications/read-all", Map.of());
        JsonNode read = section(home(dev), "MY_ITEMS");
        assertThat(rowItems(read)).as("still the newest assignment first").containsExactly(later, first, screen, own);
        assertThat(read.path("rows").get(0).path("mark").isNull()).as("read in the bell: no longer new").isTrue();

        long table = create(ba, ItemType.TABLE, "HA", Map.of("origin", "NEW"));
        links.add(admin, LinkType.USES, first, table, Map.of("crud", "R"));
        links.add(admin, LinkType.USES, later, table, Map.of("crud", "R"));
        drain();
        edit(ba, table, "name", "바뀐 테이블");
        drain();
        JsonNode recheck = section(home(dev), "RECHECK");
        assertThat(recheck.path("count").asInt()).isEqualTo(2);
        assertThat(recheck.path("recheck").get(0).path("source").path("id").asLong()).isEqualTo(table);
        assertThat(keys(home(dev)).getFirst()).isEqualTo("RECHECK");
    }

    // ---- 최근 본 항목 and 고정

    private List<Long> marks(UserPrincipal u, String which) {
        List<Long> out = new ArrayList<>();
        session(u).get("/api/projects/" + p + "/marks").json().path(which).forEach(m -> out.add(m.path("item").path("id").asLong()));
        return out;
    }

    private TestResponse seen(UserPrincipal u, long id) {
        clock.advance(Duration.ofSeconds(1));
        return session(u).post("/api/items/" + id + "/seen", Map.of());
    }

    @Test
    void openingADetailPutsItFirstUnderRecent_theNewestTwentyAreKept_andAPinComesFirstUntilItIsTakenOff() {
        List<Long> ids = new ArrayList<>();
        for (int i = 0; i < 22; i++) ids.add(create(ba, ItemType.SCREEN));
        for (long id : ids) assertThat(seen(dev, id).json().path("pinned").asBoolean()).isFalse();

        List<Long> newestFirst = new ArrayList<>(ids).reversed();
        assertThat(marks(dev, "recent")).containsExactlyElementsOf(newestFirst.subList(0, 20));
        JsonNode recent = section(home(dev), "RECENT");
        assertThat(recent.path("count").asInt()).isEqualTo(20);
        assertThat(rowItems(recent)).containsExactlyElementsOf(newestFirst.subList(0, 10));

        assertThat(seen(dev, ids.get(1)).status()).isEqualTo(200);
        assertThat(marks(dev, "recent")).as("seen again: first, and the oldest left goes").startsWith(ids.get(1)).hasSize(20)
                .doesNotContain(ids.get(0), ids.get(2));

        long pinned = ids.get(5);
        assertThat(session(dev).put("/api/items/" + pinned + "/pin", Map.of()).json().path("pinned").asBoolean()).isTrue();
        assertThat(session(dev).put("/api/items/" + pinned + "/pin", Map.of()).status()).as("twice").isEqualTo(200);
        assertThat(seen(dev, pinned).json().path("pinned").asBoolean()).isTrue();
        assertThat(marks(dev, "pinned")).containsExactly(pinned);
        assertThat(marks(dev, "recent")).doesNotContain(pinned);
        JsonNode withPin = section(home(dev), "RECENT").path("rows").get(0);
        assertThat(withPin.path("item").path("id").asLong()).isEqualTo(pinned);
        assertThat(withPin.path("mark").asString()).isEqualTo("PINNED");
        assertThat(marks(ba, "pinned")).as("one's own").isEmpty();

        assertThat(session(dev).delete("/api/items/" + pinned + "/pin", Map.of()).json().path("pinned").asBoolean()).isFalse();
        assertThat(marks(dev, "pinned")).isEmpty();
        assertThat(marks(dev, "recent")).startsWith(pinned);

        delete(ids.get(21));
        assertThat(marks(dev, "recent")).as("a deleted item leaves the list").doesNotContain(ids.get(21));
        assertThat(seen(dev, ids.get(21)).status()).isEqualTo(404);
        assertThat(session(dev).put("/api/items/" + Long.MAX_VALUE + "/pin", Map.of()).status()).isEqualTo(404);
    }

    private Instant recentAt(UserPrincipal u, long id) {
        return jdbc.sql("select at from user_item_mark where user_id = ? and item_id = ? and kind = 'RECENT'").param(u.id()).param(id)
                .query(OffsetDateTime.class).single().toInstant();
    }

    @Test
    void seeingTheItemThatIsAlreadyTheNewestRecentWritesNothing_anotherInBetweenMakesItWriteAgain() {
        long a = create(ba, ItemType.SCREEN);
        long b = create(ba, ItemType.SCREEN);
        assertThat(seen(dev, a).status()).isEqualTo(200);
        Instant first = recentAt(dev, a);

        TestResponse again = seen(dev, a);
        assertThat(again.status()).isEqualTo(200);
        assertThat(again.json().path("pinned").asBoolean()).isFalse();
        assertThat(recentAt(dev, a)).as("already the newest: not written").isEqualTo(first);

        seen(dev, b);
        seen(dev, a);
        assertThat(recentAt(dev, a)).isAfter(first);
        assertThat(marks(dev, "recent")).startsWith(a, b);

        delete(a);
        assertThat(seen(dev, a).status()).as("deleted, though still the newest mark").isEqualTo(404);
    }

    @Test
    void whetherAnItemIsPinnedReadsWithoutMarkingItSeen() {
        long a = create(ba, ItemType.SCREEN);
        assertThat(session(dev).get("/api/items/" + a + "/pin").json().path("pinned").asBoolean()).isFalse();
        session(dev).put("/api/items/" + a + "/pin", Map.of());
        assertThat(session(dev).get("/api/items/" + a + "/pin").json().path("pinned").asBoolean()).isTrue();
        assertThat(session(ba).get("/api/items/" + a + "/pin").json().path("pinned").asBoolean()).as("one's own").isFalse();
        assertThat(marks(dev, "recent")).doesNotContain(a);
    }

    // ---- 첫 안내

    @Test
    void theGuideShowsOnHomeUntilTheUserClosesIt_forThemAlone_andComesBackWhenTheyAskForItAgain() {
        long other = projects.createProject("G" + UUID.randomUUID().toString().substring(0, 8), "안내", null);
        assertThat(home(biz).path("guide").asBoolean()).isTrue();

        assertThat(session(biz).put("/api/me/guide/dismissed", Map.of()).status()).isEqualTo(204);
        assertThat(session(biz).put("/api/me/guide/dismissed", Map.of()).status()).as("twice changes nothing").isEqualTo(204);
        assertThat(home(biz).path("guide").asBoolean()).isFalse();
        assertThat(session(biz).get("/api/projects/" + other + "/home").json().path("guide").asBoolean()).as("every project").isFalse();
        assertThat(home(biz2).path("guide").asBoolean()).as("another user's own").isTrue();

        assertThat(session(biz).delete("/api/me/guide/dismissed", Map.of()).status()).isEqualTo(204);
        assertThat(home(biz).path("guide").asBoolean()).isTrue();
    }

    // ---- 조회

    @Test
    void aViewerReadsTheProjectsRequirementsByTypeAndStatus() {
        create(admin, ItemType.GOAL, "HA", Map.of());
        long submitted = create(biz, ItemType.BIZ_REQ);
        act(biz, submitted, Action.SUBMIT, null);
        create(biz, ItemType.BIZ_REQ);
        delete(create(biz, ItemType.BIZ_REQ));
        create(ba, ItemType.BA_REQ);
        create(ba, ItemType.SCREEN);

        JsonNode totals = section(home(viewer), "REQ_TOTALS");
        assertThat(totals.path("count").asInt()).isEqualTo(4);
        assertThat(groups(totals)).containsExactly("GOAL 진행중 1", "BIZ_REQ 작성중 1", "BIZ_REQ 제출 1", "BA_REQ 작성중 1");
    }
}
