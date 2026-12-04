package req.flow;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;

import java.time.Duration;
import java.time.temporal.ChronoUnit;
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
import req.change.Change;
import req.change.Lane;
import req.change.LaneHandler;
import req.change.Queued;
import req.change.RecordingLanes;
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.item.HistoryEntry;
import req.item.HistoryService;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.link.LinkView;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestSession;
import req.support.TestWs;
import tools.jackson.databind.JsonNode;

/** The automatic transitions (P2, P3, P3a, O5), drained the way the FLOW lane runs them. */
class FlowReactorTest extends IntegrationTest {

    @Autowired FlowReactor reactor;
    @Autowired WorkflowService workflow;
    @Autowired ItemService items;
    @Autowired HistoryService history;
    @Autowired LinkService links;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired ApplicationContext context;

    private UserPrincipal admin;
    private UserPrincipal ba;
    private UserPrincipal biz1;
    private UserPrincipal biz2;
    private long p;

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("R" + UUID.randomUUID().toString().substring(0, 8), "반응", null);
        long mg = projects.createBiz(p, "MG", "증거금").id();
        ba = person(Role.BA, mg);
        biz1 = person(Role.BUSINESS);
        biz2 = person(Role.BUSINESS);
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

    private long create(UserPrincipal u, ItemType type, String name) {
        BatchResult r = items.apply(u, p, new Batch(List.of(new NewItem(type, null, null, Map.of("name", name, "biz", "MG", "fields.content", name + "의 내용"))), List.of(),
                List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private LinkView refines(long bizReq, long baReq) {
        return links.add(admin, LinkType.REFINES, bizReq, baReq, Map.of());
    }

    private void act(UserPrincipal u, long id, Action a) {
        clock.advance(Duration.ofSeconds(1));
        workflow.act(u, id, a, a.needsText() ? "이유" : null, status(id), null);
    }

    private void rename(UserPrincipal u, long id, String name) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(u, p, new Batch(List.of(), List.of(new FieldEdit(id, "name", name)), List.of(), List.of(), List.of())).rejected())
                .isEmpty();
    }

    private void delete(long id) {
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of()));
    }

    private void restore(long id) {
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(), List.of(id), List.of()));
    }

    private String status(long id) {
        return jdbc.sql("select status from item where id = ?").param(id).query(String.class).single();
    }

    /** Drains the whole queue with the real FLOW reaction; what NOTIFY took for this test's project. */
    private List<Change> drain() {
        return drain(reactor);
    }

    private List<Change> drain(LaneHandler flow) {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes lanes = RecordingLanes.with(context, flow);
        lanes.drainNow();
        return lanes.notifies().changesOf(p);
    }

    private List<String> statusCauses(long id) {
        return history.list(id).stream().filter(h -> "status".equals(h.field())).map(h -> h.newValue() + " " + h.cause()).toList();
    }

    private int rounds(long id) {
        return jdbc.sql("select count(*) from confirm_round where item_id = ?").param(id).query(Integer.class).single();
    }

    /** A BA 요구사항 linked to the 현업 요구사항, confirmed by their authors. */
    private long confirmedBa(String name, long... bizReqs) {
        long req = create(ba, ItemType.BA_REQ, name);
        for (long h : bizReqs) refines(h, req);
        act(ba, req, Action.REQUEST_CONFIRM);
        for (FlowView.RecipientView r : workflow.view(ba, req).round().recipients()) {
            act(directory.principal(r.user().id()), req, Action.CONFIRM);
        }
        assertThat(status(req)).isEqualTo("확인완료");
        return req;
    }

    // ---- P2

    @Test
    void aRefinesLinkToASubmittedBizReqStartsItsAnalysis() {
        long submitted = create(biz1, ItemType.BIZ_REQ, "제출한 것"), draft = create(biz1, ItemType.BIZ_REQ, "쓰는 중"),
                undone = create(biz1, ItemType.BIZ_REQ, "링크를 되돌림");
        act(biz1, submitted, Action.SUBMIT);
        act(biz1, undone, Action.SUBMIT);
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(submitted, req);
        refines(draft, req);
        links.remove(admin, refines(undone, req).id());

        drain();
        assertThat(status(submitted)).isEqualTo("분석중");
        assertThat(statusCauses(submitted)).containsExactly("제출 SUBMIT", "분석중 AUTO:REFINES_ADDED");
        assertThat(history.list(submitted).getLast().changedBy()).as("as the one who linked it").isEqualTo(admin.id());
        assertThat(status(draft)).isEqualTo("작성중");
        assertThat(status(undone)).as("the link was gone when the pass ran").isEqualTo("제출");
    }

    @Test
    void aRecipientReadsTheBizReqItRefines_andTakesAConfirmationBackUntilTheBaActs() {
        long h = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        act(biz1, h, Action.SUBMIT);
        long one = create(ba, ItemType.BA_REQ, "하나");
        refines(h, one);
        drain();
        act(ba, one, Action.REQUEST_CONFIRM);
        assertThat(workflow.view(biz1, one).origins()).singleElement().satisfies(o -> {
            assertThat(o.id()).isEqualTo(h);
            assertThat(o.code()).isNotBlank();
            assertThat(o.name()).isEqualTo("현업 요구사항");
            assertThat(String.valueOf(o.content())).contains("현업 요구사항의 내용");
        });
        assertThat(workflow.view(ba, one).origins()).as("not asked").isEmpty();

        act(biz1, one, Action.CONFIRM);
        drain();
        assertThat(status(one)).isEqualTo("확인완료");
        assertThat(status(h)).isEqualTo("반영완료");
        assertThat(workflow.view(biz1, one).actions()).extracting(FlowView.ActionView::action).containsExactly(Action.UNCONFIRM);
        assertThat(workflow.view(biz2, one).actions()).as("not asked").isEmpty();

        act(biz1, one, Action.UNCONFIRM);
        FlowView back = workflow.view(biz1, one);
        assertThat(back.status()).isEqualTo("확인요청");
        assertThat(back.round().seq()).isEqualTo(1);
        assertThat(back.round().open()).isTrue();
        assertThat(back.round().recipients()).singleElement().satisfies(r -> assertThat(r.answer()).isNull());
        assertThat(back.actions()).extracting(FlowView.ActionView::action).containsExactly(Action.CONFIRM, Action.ASK_REVISION);
        drain();
        assertThat(status(h)).isEqualTo("분석중");
        assertThat(statusCauses(one)).containsExactly("확인요청 REQUEST_CONFIRM", "확인완료 AUTO:ALL_CONFIRMED", "확인요청 UNCONFIRM");

        act(biz1, one, Action.CONFIRM);
        drain();
        rename(ba, one, "하나, 고침");
        drain();
        assertThat(workflow.view(biz1, one).round().seq()).as("the BA acted: round 2").isEqualTo(2);
        assertThat(workflow.view(biz1, one).actions()).extracting(FlowView.ActionView::action).doesNotContain(Action.UNCONFIRM);
    }

    @Test
    void theBizReqIsReflectedOnceEveryLiveBaReqIsConfirmedAndGoesBackOtherwise() {
        long h = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        act(biz1, h, Action.SUBMIT);
        long one = create(ba, ItemType.BA_REQ, "하나");
        long two = create(ba, ItemType.BA_REQ, "둘");
        refines(h, one);
        refines(h, two);
        drain();
        assertThat(status(h)).isEqualTo("분석중");

        act(ba, one, Action.REQUEST_CONFIRM);
        act(biz1, one, Action.CONFIRM);
        drain();
        assertThat(status(h)).as("둘 is not confirmed yet").isEqualTo("분석중");
        act(ba, two, Action.REQUEST_CONFIRM);
        act(biz1, two, Action.CONFIRM);
        drain();
        assertThat(status(h)).isEqualTo("반영완료");

        long three = create(ba, ItemType.BA_REQ, "셋");
        LinkView link = refines(h, three);
        drain();
        assertThat(status(h)).as("a new BA 요구사항 to confirm").isEqualTo("분석중");
        delete(three);
        drain();
        assertThat(status(h)).as("셋 deleted").isEqualTo("반영완료");
        restore(three);
        drain();
        assertThat(status(h)).as("셋 restored").isEqualTo("분석중");
        links.remove(admin, link.id());
        drain();
        assertThat(status(h)).as("셋 unlinked").isEqualTo("반영완료");
        assertThat(statusCauses(h)).containsExactly("제출 SUBMIT", "분석중 AUTO:REFINES_ADDED", "반영완료 AUTO:ROLLUP", "분석중 AUTO:ROLLUP",
                "반영완료 AUTO:ROLLUP", "분석중 AUTO:ROLLUP", "반영완료 AUTO:ROLLUP");

        delete(one);
        delete(two);
        drain();
        assertThat(status(h)).as("no live BA 요구사항 left").isEqualTo("분석중");
    }

    @Test
    void startingTheAnalysisOfAnAlreadyConfirmedBizReqReflectsIt() {
        long h = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        confirmedBa("BA 요구사항", h);
        drain();
        assertThat(status(h)).as("작성중 does not settle").isEqualTo("작성중");
        act(biz1, h, Action.SUBMIT);
        act(ba, h, Action.START_ANALYSIS);
        drain();
        assertThat(status(h)).isEqualTo("반영완료");
        assertThat(rollups(h)).as("the history says which rule set it, and why")
                .containsExactly("BIZ_REFLECTED 반영완료 BA 요구사항이 모두 확인완료입니다.");
    }

    // ---- roll-ups (Rollup.ROLLUPS)

    private long goal(String name) {
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.GOAL, null, null, Map.of("name", name))), List.of(), List.of(),
                List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void setStatus(long id, String status) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(id, "status", status)), List.of(), List.of(), List.of()))
                .rejected()).isEmpty();
    }

    /** The item's roll-up EVENT rows: rule, status, why. */
    private List<String> rollups(long id) {
        return history.list(id).stream().filter(h -> "rollup".equals(h.field())).map(h -> {
            JsonNode v = jsonMapper.valueToTree(h.newValue());
            return v.get("rule").asString() + " " + v.get("to").asString() + " " + v.get("why").asString();
        }).toList();
    }

    @Test
    void aGoalIsDoneOnceEveryBizReqIsReflectedOrRejected_andReopensWithOne() {
        long g = goal("RFP 요구사항");
        long reflected = create(biz1, ItemType.BIZ_REQ, "반영될 것");
        long rejected = create(biz1, ItemType.BIZ_REQ, "반려될 것");
        act(biz1, reflected, Action.SUBMIT);
        act(biz1, rejected, Action.SUBMIT);
        links.add(admin, LinkType.GOAL_REQ, g, reflected, Map.of());
        links.add(admin, LinkType.GOAL_REQ, g, rejected, Map.of());
        long one = create(ba, ItemType.BA_REQ, "하나");
        refines(reflected, one);
        drain();
        act(admin, rejected, Action.REJECT);
        drain();
        assertThat(status(g)).as("one is still 분석중").isEqualTo("진행중");

        act(ba, one, Action.REQUEST_CONFIRM);
        act(biz1, one, Action.CONFIRM);
        drain();
        assertThat(status(reflected)).isEqualTo("반영완료");
        assertThat(status(g)).isEqualTo("완료");

        refines(reflected, create(ba, ItemType.BA_REQ, "둘"));
        drain();
        assertThat(status(reflected)).isEqualTo("분석중");
        assertThat(status(g)).as("a 현업 요구사항 reopened: the 과제 reopens").isEqualTo("진행중");
        assertThat(statusCauses(g)).containsExactly("완료 AUTO:ROLLUP", "진행중 AUTO:ROLLUP");
        assertThat(rollups(g)).containsExactly("GOAL_DONE 완료 현업 요구사항이 모두 반영완료 또는 반려입니다.",
                "GOAL_DONE 진행중 반영완료 또는 반려가 아닌 현업 요구사항이 있습니다.");
        assertThat(history.list(g).getLast().changedBy()).as("as the one whose change it follows").isEqualTo(admin.id());
    }

    @Test
    void aGoalSetByHandFollowsItsBizReqs_butOneWithoutAnyKeepsIt() {
        long lone = goal("혼자인 과제");
        setStatus(lone, "완료");
        drain();
        assertThat(status(lone)).isEqualTo("완료");

        long g = goal("과제");
        long h = create(biz1, ItemType.BIZ_REQ, "쓰는 중");
        links.add(admin, LinkType.GOAL_REQ, g, h, Map.of());
        drain();
        assertThat(status(g)).isEqualTo("진행중");
        setStatus(g, "완료");
        drain();
        assertThat(status(g)).as("its 현업 요구사항 is 작성중").isEqualTo("진행중");
        assertThat(statusCauses(g)).containsExactly("완료 null", "진행중 AUTO:ROLLUP");
    }

    // ---- P3, P3a

    @Test
    void aContentChangeReopensAConfirmedBaReqWithTheRecipientsRecomputed() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나");
        act(biz1, h1, Action.SUBMIT);
        long req = confirmedBa("BA 요구사항", h1);
        drain();
        assertThat(status(h1)).isEqualTo("반영완료");
        long h2 = create(biz2, ItemType.BIZ_REQ, "둘");
        refines(h2, req);
        drain();

        rename(ba, req, "BA 요구사항 고침");
        List<Change> notified = drain();
        assertThat(status(req)).isEqualTo("확인요청");
        assertThat(status(h1)).as("settled by the next pass, from the Status change the reopen queued").isEqualTo("분석중");
        FlowView.RoundView round = workflow.view(ba, req).round();
        assertThat(round.seq()).isEqualTo(2);
        assertThat(round.reason()).isEqualTo("CONTENT_CHANGED");
        assertThat(round.reasonLabel()).isEqualTo("내용 변경");
        assertThat(round.requestedBy().id()).as("as the one who changed it").isEqualTo(ba.id());
        assertThat(round.recipients()).extracting(r -> r.user().id()).containsExactlyInAnyOrder(biz1.id(), biz2.id());
        assertThat(statusCauses(req)).endsWith("확인요청 AUTO:CONTENT_CHANGED");
        assertThat(notified).filteredOn(c -> c instanceof Change.RoundOpened).singleElement()
                .satisfies(c -> assertThat(((Change.RoundOpened) c).itemId()).isEqualTo(req));
        assertThat(history.list(req).stream().filter(e -> "EVENT".equals(e.op())).toList().getLast())
                .extracting(HistoryEntry::field, HistoryEntry::cause).containsExactly("round", "AUTO:CONTENT_CHANGED");
    }

    @Test
    void aContentChangeWithNobodyToAskGoesBackToDraft() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나");
        long req = confirmedBa("BA 요구사항", h1);
        drain();
        assertThat(admin().patch("/api/admin/users/" + biz1.id(), Map.of("active", false)).status()).isEqualTo(200);

        rename(ba, req, "BA 요구사항 고침");
        List<Change> notified = drain();
        assertThat(status(req)).isEqualTo("작성중");
        assertThat(rounds(req)).isEqualTo(1);
        assertThat(statusCauses(req)).endsWith("작성중 AUTO:CONTENT_CHANGED");
        assertThat(notified).noneMatch(c -> c instanceof Change.RoundOpened);
    }

    @Test
    void anImportsReopenNotifiesNobody() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나");
        act(biz1, h1, Action.SUBMIT);
        long req = confirmedBa("BA 요구사항", h1);
        drain();
        assertThat(status(h1)).isEqualTo("반영완료");

        items.applyImport(ba, p, new Batch(List.of(), List.of(new FieldEdit(req, "name", "가져와 고침")), List.of(), List.of(), List.of()));
        List<Change> notified = drain();
        assertThat(status(req)).isEqualTo("확인요청");
        assertThat(rounds(req)).isEqualTo(2);
        assertThat(status(h1)).isEqualTo("분석중");
        assertThat(notified).as("no round, no status, no content note for an import").isEmpty();
    }

    @Test
    void aContentChangeDuringARequestClearsTheAnswersGiven() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나"), h2 = create(biz2, ItemType.BIZ_REQ, "둘");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h1, req);
        refines(h2, req);
        act(ba, req, Action.REQUEST_CONFIRM);
        rename(ba, req, "아직 아무도 답하지 않음");
        assertThat(drain()).as("nothing to clear").noneMatch(c -> c instanceof Change.AnswersReset);

        act(biz1, req, Action.CONFIRM);
        rename(ba, req, "BA 요구사항 고침");
        List<Change> notified = drain();

        assertThat(status(req)).isEqualTo("확인요청");
        FlowView.RoundView round = workflow.view(ba, req).round();
        assertThat(round.seq()).as("the same round").isEqualTo(1);
        assertThat(round.recipients()).extracting(r -> r.user().id(), FlowView.RecipientView::answer)
                .containsExactlyInAnyOrder(tuple(biz1.id(), null), tuple(biz2.id(), null));
        assertThat(notified).filteredOn(c -> c instanceof Change.AnswersReset).singleElement()
                .isEqualTo(new Change.AnswersReset(req, round.id(), List.of(biz1.id())));
        HistoryEntry reset = history.list(req).stream().filter(e -> "EVENT".equals(e.op())).toList().getLast();
        assertThat(reset.field()).isEqualTo("answer");
        assertThat(reset.cause()).isEqualTo("AUTO:CONTENT_CHANGED");
        assertThat(reset.newValue()).isNull();

        act(biz2, req, Action.CONFIRM);
        assertThat(status(req)).as("biz1 has to confirm the new text").isEqualTo("확인요청");
        act(biz1, req, Action.CONFIRM);
        assertThat(status(req)).isEqualTo("확인완료");
    }

    /** O5: the round waited only for a recipient who was then deactivated: it completes, and the 현업 요구사항 settles. */
    @Test
    void aDeactivatedRecipientNoLongerHoldsTheRoundUp() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나"), h2 = create(biz2, ItemType.BIZ_REQ, "둘");
        act(biz1, h1, Action.SUBMIT);
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h1, req);
        refines(h2, req);
        act(ba, req, Action.REQUEST_CONFIRM);
        act(biz1, req, Action.CONFIRM);
        drain();
        assertThat(status(h1)).isEqualTo("분석중");

        assertThat(admin().patch("/api/admin/users/" + biz2.id(), Map.of("active", false)).status()).isEqualTo(200);
        drain();
        assertThat(status(req)).isEqualTo("확인완료");
        assertThat(statusCauses(req)).endsWith("확인완료 AUTO:ALL_CONFIRMED");
        assertThat(workflow.view(ba, req).round().open()).isFalse();
        assertThat(status(h1)).isEqualTo("반영완료");
    }

    /** A waiting recipient made 조회 mid-round is out of the round as a deactivated one is, and the 현업 요구사항 settles. */
    @Test
    void aRecipientMade조회MidRoundNoLongerHoldsTheRoundUp() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나"), h2 = create(biz2, ItemType.BIZ_REQ, "둘");
        act(biz1, h1, Action.SUBMIT);
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h1, req);
        refines(h2, req);
        act(ba, req, Action.REQUEST_CONFIRM);
        act(biz1, req, Action.CONFIRM);
        drain();

        assertThat(admin().patch("/api/admin/users/" + biz2.id(), Map.of("role", "VIEWER")).status()).isEqualTo(200);
        drain();
        assertThat(status(req)).isEqualTo("확인완료");
        assertThat(statusCauses(req)).endsWith("확인완료 AUTO:ALL_CONFIRMED");
        assertThat(status(h1)).isEqualTo("반영완료");
        FlowView.RecipientView left = workflow.view(ba, req).round().recipients().stream().filter(r -> r.user().id() == biz2.id()).findFirst().orElseThrow();
        assertThat(left.left()).as("the round says why they are out").isEqualTo("조회 역할");
    }

    /** The 현업 요구사항's 진행 줄 counts its BA 요구사항: a drawer showing it hears when one of them moves. */
    @Test
    void aBa요구사항ThatMovesTellsTheDrawersOfThe현업요구사항ItRefines() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나");
        act(biz1, h1, Action.SUBMIT);
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h1, req);
        drain();
        TestSession s = anon();
        assertThat(s.post("/api/auth/login", Map.of("login", biz1.login(), "password", PW)).status()).isEqualTo(200);
        try (TestWs ws = s.ws()) {
            ws.send(Map.of("t", "hello", "build", "dev"));
            ws.poll("hello", Duration.ofSeconds(10));
            var sub = new java.util.LinkedHashMap<String, Object>();
            sub.put("t", "sub");
            sub.put("project", p);
            sub.put("type", "BIZ_REQ");
            sub.put("parent", null);
            ws.send(sub);
            ws.send(Map.of("t", "ping"));
            ws.poll("pong", Duration.ofSeconds(10));

            act(ba, req, Action.REQUEST_CONFIRM);
            JsonNode m = ws.poll("flow", Duration.ofSeconds(10));
            assertThat(m.path("type").asString()).isEqualTo("BIZ_REQ");
            assertThat(m.path("item").asLong()).isEqualTo(h1);
        }
    }

    /** At-least-once: the same rows handled twice reach the state once would. */
    @Test
    void aPassRunTwiceLeavesTheSameState() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나");
        act(biz1, h1, Action.SUBMIT);
        long req = confirmedBa("BA 요구사항", h1);
        drain();
        rename(ba, req, "BA 요구사항 고침");
        long other = create(ba, ItemType.BA_REQ, "다른 것");
        refines(h1, other);

        LaneHandler twice = new LaneHandler() {
            @Override
            public Lane lane() {
                return Lane.FLOW;
            }

            @Override
            public void handle(List<Queued> rows) {
                reactor.handle(rows);
                reactor.handle(rows);
            }
        };
        drain(twice);
        assertThat(status(req)).isEqualTo("확인요청");
        assertThat(rounds(req)).isEqualTo(2);
        assertThat(status(h1)).isEqualTo("분석중");
        assertThat(statusCauses(req)).containsExactly("확인요청 REQUEST_CONFIRM", "확인완료 AUTO:ALL_CONFIRMED", "확인요청 AUTO:CONTENT_CHANGED");
        assertThat(statusCauses(h1)).containsExactly("제출 SUBMIT", "분석중 AUTO:REFINES_ADDED", "반영완료 AUTO:ROLLUP", "분석중 AUTO:ROLLUP");
    }
}
