package req.flow;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import java.time.Duration;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.comment.CommentService;
import req.comment.ThreadView;
import req.common.ApiException;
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
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/** P2 and P3 actions as a user takes them: one item, one transaction, the round's rules, O2 and O5. */
class WorkflowServiceTest extends IntegrationTest {

    @Autowired WorkflowService workflow;
    @Autowired ItemService items;
    @Autowired HistoryService history;
    @Autowired LinkService links;
    @Autowired CommentService comments;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private UserPrincipal admin;
    private UserPrincipal ba;
    private UserPrincipal otherBa;
    private UserPrincipal biz1;
    private UserPrincipal biz2;
    private long p;

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("F" + UUID.randomUUID().toString().substring(0, 8), "흐름", null);
        long mg = projects.createBiz(p, "MG", "증거금").id();
        ba = person(Role.BA, mg);
        otherBa = person(Role.BA);
        biz1 = person(Role.BUSINESS);
        biz2 = person(Role.BUSINESS);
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
        TestResponse r = s.post("/api/auth/login", Map.of("login", u.login(), "password", PW));
        assertThat(r.status()).isEqualTo(200);
        return s;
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

    private String status(long id) {
        return items.get(id).status();
    }

    /** One action as the drawer sends it: on the status the user sees now. */
    private FlowView act(UserPrincipal u, long id, Action a, String text) {
        clock.advance(Duration.ofSeconds(1));
        return workflow.act(u, id, a, text, status(id), items.get(id).version());
    }

    private FlowView act(UserPrincipal u, long id, Action a) {
        return act(u, id, a, null);
    }

    private static void refused(Runnable r, String code, String message) {
        assertThatThrownBy(r::run).isInstanceOfSatisfying(ApiException.class, e -> {
            assertThat(e.code()).isEqualTo(code);
            if (message != null) assertThat(e.getMessage()).isEqualTo(message);
        });
    }

    private List<String> statusCauses(long id) {
        return history.list(id).stream().filter(h -> "status".equals(h.field())).map(h -> h.newValue() + " " + h.cause()).toList();
    }

    /** The changes of the kind queued for the lane in this test's project, oldest first. */
    private List<JsonNode> queued(String lane, String kind) {
        return jdbc.sql("""
                select e.v::text from change_queue q, jsonb_array_elements(q.changes) with ordinality e(v, n)
                where q.project_id = ? and q.lane = ? and e.v->>'k' = ? order by q.id, e.n""")
                .param(p).param(lane).param(kind).query(String.class).list().stream().map(jsonMapper::readTree).toList();
    }

    // ---- 현업 요구사항 (P2)

    @Test
    void aBizReqGoesThroughItsActions() {
        long req = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        assertThat(act(biz1, req, Action.SUBMIT).status()).isEqualTo("제출");
        assertThat(act(biz1, req, Action.WITHDRAW).status()).isEqualTo("작성중");
        act(biz1, req, Action.SUBMIT);
        assertThat(act(ba, req, Action.START_ANALYSIS).status()).isEqualTo("분석중");
        assertThat(act(ba, req, Action.REJECT, "  범위 밖입니다 ").status()).isEqualTo("반려");
        assertThat(act(biz1, req, Action.RESUBMIT).status()).isEqualTo("제출");

        assertThat(statusCauses(req)).containsExactly("제출 SUBMIT", "작성중 WITHDRAW", "제출 SUBMIT", "분석중 START_ANALYSIS", "반려 REJECT",
                "제출 RESUBMIT");
        assertThat(history.list(req).stream().filter(h -> "status".equals(h.field())).map(HistoryEntry::changedBy).toList())
                .containsExactly(biz1.id(), biz1.id(), biz1.id(), ba.id(), ba.id(), biz1.id());
        List<ThreadView> threads = comments.forItem(req);
        assertThat(threads).singleElement().satisfies(t -> {
            assertThat(t.field()).as("a row comment").isNull();
            assertThat(t.comments()).extracting(c -> c.authorId(), c -> c.body()).containsExactly(tuple(ba.id(), "반려: 범위 밖입니다"));
        });
    }

    @Test
    void aRejectedBizReqSaysWhoRejectedItWhenAndWhy_untilItIsResubmitted() {
        long req = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        act(biz1, req, Action.SUBMIT);
        assertThat(workflow.view(biz1, req).progress().rejection()).isNull();
        act(ba, req, Action.REJECT, "  예전 사유 ");
        act(biz1, req, Action.RESUBMIT);
        act(ba, req, Action.REJECT, "  범위 밖입니다. \n 다음 차수에 넣으세요. ");
        FlowView.Rejection r = workflow.view(biz1, req).progress().rejection();
        assertThat(r.by().id()).isEqualTo(ba.id());
        assertThat(r.by().name()).isEqualTo(ba.displayName());
        assertThat(r.at()).isEqualTo(clock.instant());
        assertThat(r.reason()).isEqualTo("범위 밖입니다. \n 다음 차수에 넣으세요.");

        act(biz1, req, Action.RESUBMIT);
        assertThat(workflow.view(biz1, req).progress().rejection()).isNull();
    }

    @Test
    void theAuthorOrAdminSubmitsAndAnEditingBaOrAdminAnalyzes() {
        long req = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        String byAuthor = "작성자나 관리자만 할 수 있습니다.", byBa = "이 업무를 맡은 BA나 관리자만 할 수 있습니다.";
        refused(() -> act(ba, req, Action.SUBMIT), "REFUSED", byAuthor);
        refused(() -> act(biz2, req, Action.SUBMIT), "REFUSED", byAuthor);
        act(admin, req, Action.SUBMIT);
        refused(() -> act(biz1, req, Action.START_ANALYSIS), "REFUSED", byBa);
        refused(() -> act(otherBa, req, Action.START_ANALYSIS), "REFUSED", byBa);
        refused(() -> act(biz2, req, Action.WITHDRAW), "REFUSED", byAuthor);
        act(admin, req, Action.START_ANALYSIS);
        refused(() -> act(biz1, req, Action.REJECT, "아니요"), "REFUSED", byBa);
        assertThat(status(req)).isEqualTo("분석중");
        refused(() -> act(biz1, req, Action.RESUBMIT), "REFUSED", "지금 상태(분석중)에서는 '재제출'을 할 수 없습니다.");
    }

    @Test
    void aReasonIsRequiredAndNothingIsWrittenWithoutOne() {
        long req = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        act(biz1, req, Action.SUBMIT);
        refused(() -> act(ba, req, Action.REJECT, "   "), "TEXT_REQUIRED", "반려 사유를 적어 주세요.");
        refused(() -> act(ba, req, Action.REJECT, null), "TEXT_REQUIRED", null);
        assertThat(status(req)).isEqualTo("제출");
        assertThat(comments.forItem(req)).isEmpty();
    }

    @Test
    void anItemWithoutAWorkflowOffersNothingAndAMissingOneIs404() {
        long screen = create(admin, ItemType.SCREEN, "화면");
        FlowView v = workflow.view(admin, screen);
        assertThat(v.actions()).isEmpty();
        assertThat(v.round()).isNull();
        assertThat(v.status()).isEqualTo("작성중");
        refused(() -> act(admin, screen, Action.SUBMIT), "REFUSED", null);
        refused(() -> workflow.view(admin, Long.MAX_VALUE), "NOT_FOUND", null);
    }

    // ---- BA 요구사항 (P3)

    @Test
    void aConfirmRequestGoesToWhomTheBaChoseWithANote_andFromRoundTwoSaysWhatChangedSinceRoundOne() {
        long h = create(biz1, ItemType.BIZ_REQ, "하나");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h, req);
        FlowView before = workflow.view(ba, req);
        assertThat(before.ask().recipients()).extracting(FlowView.UserRef::id).as("the writers of what it refines").containsExactly(biz1.id());
        assertThat(before.ask().recipients()).extracting(FlowView.UserRef::name).containsExactly(biz1.displayName());
        assertThat(before.changed()).isEmpty();
        assertThat(workflow.view(biz1, req).ask()).as("not one who may ask").isNull();

        refused(() -> workflow.act(ba, req, Action.REQUEST_CONFIRM, null, status(req), null, List.of(ba.id())), "INVALID_RECIPIENT", null);
        refused(() -> workflow.act(ba, req, Action.REQUEST_CONFIRM, null, status(req), null, List.of(-1L)), "INVALID_RECIPIENT", null);
        clock.advance(Duration.ofSeconds(1));
        FlowView asked = workflow.act(ba, req, Action.REQUEST_CONFIRM, "  한도 문구를 봐 주세요 ", status(req), null, List.of(biz2.id(), biz2.id()));
        assertThat(asked.round().recipients()).extracting(r -> r.user().id()).containsExactly(biz2.id());
        assertThat(asked.round().note()).isEqualTo("한도 문구를 봐 주세요");
        assertThat(queued("NOTIFY", "RoundOpened")).singleElement().satisfies(c -> assertThat(c.path("note").asString()).isEqualTo("한도 문구를 봐 주세요"));
        assertThat(asked.changed()).isEmpty();

        act(biz2, req, Action.ASK_REVISION, "문구를 고쳐 주세요");
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(new FieldEdit(req, "fields.content", "고친 내용"), new FieldEdit(req, "fields.priority", "상")),
                List.of(), List.of(), List.of())).rejected()).isEmpty();
        assertThat(workflow.view(ba, req).changed()).containsExactly("요구사항", "우선순위");
        FlowView two = act(ba, req, Action.REQUEST_CONFIRM);
        assertThat(two.round().seq()).isEqualTo(2);
        assertThat(two.round().note()).isNull();
        assertThat(two.round().recipients()).extracting(r -> r.user().id()).as("none chosen: the writers").containsExactly(biz1.id());
        assertThat(workflow.view(biz1, req).changed()).as("the 현업 reads the same").containsExactly("요구사항", "우선순위");
    }

    @Test
    void aViewerIsNeverAsked_chosenTheRequestIsRefused_asAWriterOfWhatItRefinesItIsLeftOut_andItNeverAnswers() {
        UserPrincipal viewer = person(Role.VIEWER);
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나"), h2 = create(biz2, ItemType.BIZ_REQ, "둘");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h1, req);
        refines(h2, req);

        refused(() -> workflow.act(ba, req, Action.REQUEST_CONFIRM, null, status(req), null, List.of(viewer.id())), "INVALID_RECIPIENT", null);
        refused(() -> workflow.act(ba, req, Action.REQUEST_CONFIRM, null, status(req), null, List.of(biz1.id(), viewer.id())), "INVALID_RECIPIENT",
                null);
        assertThat(status(req)).as("nothing was asked").isEqualTo("작성중");
        assertThat(queued("NOTIFY", "RoundOpened")).isEmpty();

        jdbc.sql("update app_user set role = 'VIEWER' where id = ?").param(biz2.id()).update();
        directory.invalidate(biz2.id());
        UserPrincipal nowViewer = directory.principal(biz2.id());
        assertThat(workflow.view(ba, req).ask().recipients()).extracting(FlowView.UserRef::id).as("a writer who now only reads")
                .containsExactly(biz1.id());
        FlowView asked = act(ba, req, Action.REQUEST_CONFIRM);
        assertThat(asked.round().recipients()).extracting(r -> r.user().id()).containsExactly(biz1.id());

        jdbc.sql("update app_user set role = 'VIEWER' where id = ?").param(biz1.id()).update();
        directory.invalidate(biz1.id());
        UserPrincipal askedThenViewer = directory.principal(biz1.id());
        for (UserPrincipal reader : List.of(viewer, nowViewer, askedThenViewer)) {
            assertThat(workflow.view(reader, req).actions()).extracting(FlowView.ActionView::action)
                    .doesNotContain(Action.CONFIRM, Action.ASK_REVISION);
            refused(() -> act(reader, req, Action.CONFIRM), "REFUSED", null);
            refused(() -> act(reader, req, Action.ASK_REVISION, "고쳐 주세요"), "REFUSED", null);
        }
        assertThat(status(req)).isEqualTo("확인요청");
        assertThat(act(ba, req, Action.CANCEL_REQUEST).status()).as("the BA takes the request back to ask someone else").isEqualTo("작성중");
    }

    @Test
    void everyRecipientConfirmsAndTheBaReqIsConfirmed() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나"), h2 = create(biz2, ItemType.BIZ_REQ, "둘"), mine = create(ba, ItemType.BIZ_REQ, "BA 가 씀");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h1, req);
        refines(h2, req);
        refines(mine, req);

        FlowView asked = act(ba, req, Action.REQUEST_CONFIRM);
        assertThat(asked.status()).isEqualTo("확인요청");
        assertThat(asked.round().seq()).isEqualTo(1);
        assertThat(asked.round().open()).isTrue();
        assertThat(asked.round().reasonLabel()).isEqualTo("확인요청");
        assertThat(asked.round().requestedBy().id()).isEqualTo(ba.id());
        assertThat(asked.round().recipients()).as("the authors of the linked 현업 요구사항, without the actor")
                .extracting(r -> r.user().id(), FlowView.RecipientView::answer, FlowView.RecipientView::answerLabel)
                .containsExactlyInAnyOrder(tuple(biz1.id(), null, "대기"), tuple(biz2.id(), null, "대기"));
        assertThat(asked.actions()).extracting(FlowView.ActionView::action).containsExactly(Action.CANCEL_REQUEST);
        assertThat(queued("NOTIFY", "RoundOpened")).singleElement().satisfies(c -> {
            assertThat(c.path("itemId").asLong()).isEqualTo(req);
            assertThat(c.path("recipients").values().stream().map(JsonNode::asLong).toList())
                    .containsExactly(Math.min(biz1.id(), biz2.id()), Math.max(biz1.id(), biz2.id()));
        });

        assertThat(workflow.view(biz1, req).actions()).extracting(FlowView.ActionView::action).containsExactly(Action.CONFIRM, Action.ASK_REVISION);
        FlowView one = act(biz1, req, Action.CONFIRM);
        assertThat(one.status()).isEqualTo("확인요청");
        assertThat(one.round().recipients()).filteredOn(r -> r.user().id() == biz1.id()).singleElement()
                .satisfies(r -> assertThat(r.answer()).isEqualTo("CONFIRMED"));
        FlowView both = act(biz2, req, Action.CONFIRM);
        assertThat(both.status()).isEqualTo("확인완료");
        assertThat(both.round().open()).isFalse();
        assertThat(both.round().outcomeLabel()).isEqualTo("확인완료");

        assertThat(statusCauses(req)).containsExactly("확인요청 REQUEST_CONFIRM", "확인완료 AUTO:ALL_CONFIRMED");
        List<HistoryEntry> events = history.list(req).stream().filter(h -> "EVENT".equals(h.op())).toList();
        assertThat(events).extracting(HistoryEntry::field, HistoryEntry::cause, HistoryEntry::changedBy)
                .containsExactly(tuple("round", "REQUEST_CONFIRM", ba.id()), tuple("answer", "CONFIRM", biz1.id()), tuple("answer", "CONFIRM", biz2.id()));
        assertThat(queued("NOTIFY", "Answered")).extracting(c -> c.path("confirmed").asBoolean(), c -> c.path("roundClosed").asBoolean(),
                c -> c.path("requestedBy").asLong()).containsExactly(tuple(true, false, ba.id()), tuple(true, true, ba.id()));
    }

    @Test
    void oneRevisionEndsTheRoundAndANewRequestOpensTheNext() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나"), h2 = create(biz2, ItemType.BIZ_REQ, "둘");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h1, req);
        refines(h2, req);
        act(ba, req, Action.REQUEST_CONFIRM);
        act(biz1, req, Action.CONFIRM);
        refused(() -> act(biz1, req, Action.ASK_REVISION, ""), "TEXT_REQUIRED", "보완할 내용을 적어 주세요.");

        FlowView revised = act(biz1, req, Action.ASK_REVISION, "예외 처리를 적어 주세요");
        assertThat(revised.status()).as("O5: 확인 may become 보완요청 while the round is open").isEqualTo("보완요청");
        assertThat(revised.round().outcomeLabel()).isEqualTo("보완요청");
        assertThat(statusCauses(req)).containsExactly("확인요청 REQUEST_CONFIRM", "보완요청 AUTO:CHANGES_REQUESTED");
        ThreadView t = comments.forItem(req).getFirst();
        assertThat(t.field()).isNull();
        assertThat(t.comments().getFirst().body()).isEqualTo("보완요청: 예외 처리를 적어 주세요");
        assertThat(jdbc.sql("select comment_id from confirm_recipient where user_id = ?").param(biz1.id()).query(Long.class).single())
                .isEqualTo(t.comments().getFirst().id());
        refused(() -> act(biz2, req, Action.CONFIRM), "REFUSED", null);

        FlowView again = act(ba, req, Action.REQUEST_CONFIRM);
        assertThat(again.round().seq()).isEqualTo(2);
        assertThat(again.round().recipients()).allSatisfy(r -> assertThat(r.answer()).isNull());
    }

    @Test
    void aRequestCanBeCancelled() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h1, req);
        act(ba, req, Action.REQUEST_CONFIRM);
        refused(() -> act(otherBa, req, Action.CANCEL_REQUEST), "REFUSED", "이 요구사항을 고칠 수 있는 사람만 할 수 있습니다.");
        FlowView v = act(ba, req, Action.CANCEL_REQUEST);
        assertThat(v.status()).isEqualTo("작성중");
        assertThat(v.round().open()).isFalse();
        assertThat(v.round().outcomeLabel()).isEqualTo("요청 취소");
        refused(() -> act(biz1, req, Action.CONFIRM), "REFUSED", null);
    }

    @Test
    void aRequestWithNobodyToAskIsRefused() {
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refused(() -> act(ba, req, Action.REQUEST_CONFIRM), "REFUSED", Flow.NO_RECIPIENT);
        long own = create(ba, ItemType.BIZ_REQ, "BA 가 쓴 현업 요구사항");
        refines(own, req);
        refused(() -> act(ba, req, Action.REQUEST_CONFIRM), "REFUSED", Flow.NO_RECIPIENT);
        assertThat(workflow.view(ba, req).actions()).extracting(FlowView.ActionView::action, FlowView.ActionView::refusal)
                .containsExactly(tuple(Action.REQUEST_CONFIRM, Flow.NO_RECIPIENT));
        assertThat(status(req)).isEqualTo("작성중");
    }

    @Test
    void aBaReqStraightFromAGoalAsksTheGoals현업담당자_untilAWriterOfARequestItRefinesIsThereToAsk() {
        long goal = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.GOAL, null, null, Map.of("name", "계좌번호 자릿수 확대", "biz", "MG",
                "owner", ba.login() + "," + biz2.login() + "," + biz1.login()))), List.of(), List.of(), List.of(), List.of())).createdIds().getFirst();
        long req = create(ba, ItemType.BA_REQ, "계좌번호를 12자리로 보인다");
        links.add(admin, LinkType.GOAL_BA, goal, req, Map.of());
        assertThat(workflow.view(ba, req).ask().recipients()).extracting(FlowView.UserRef::id).as("the 과제's 현업 담당자, not its BA")
                .containsExactly(biz1.id(), biz2.id());

        long h = create(biz1, ItemType.BIZ_REQ, "세부 요청");
        refines(h, req);
        assertThat(workflow.view(ba, req).ask().recipients()).extracting(FlowView.UserRef::id).as("the writer of the 요청 first")
                .containsExactly(biz1.id());
        FlowView asked = act(ba, req, Action.REQUEST_CONFIRM);
        assertThat(asked.round().recipients()).extracting(r -> r.user().id()).containsExactly(biz1.id());
    }

    @Test
    void theRecipientsAreFrozenWhileTheLinksChange() {
        UserPrincipal biz3 = person(Role.BUSINESS);
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나"), h2 = create(biz2, ItemType.BIZ_REQ, "둘"), h3 = create(biz3, ItemType.BIZ_REQ, "셋");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h1, req);
        LinkView l2 = refines(h2, req);
        act(ba, req, Action.REQUEST_CONFIRM);

        refines(h3, req);
        links.remove(admin, l2.id());
        refused(() -> act(biz3, req, Action.CONFIRM), "REFUSED", "확인을 요청받은 사람만 답할 수 있습니다.");
        act(biz1, req, Action.CONFIRM);
        assertThat(status(req)).as("biz2 was asked and still is").isEqualTo("확인요청");
        assertThat(act(biz2, req, Action.CONFIRM).status()).isEqualTo("확인완료");
    }

    /** O2: an answered recipient is offered nothing more but 보완요청, and a repeated 확인 writes nothing. */
    @Test
    void aRepeatedActionChangesNothing() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나"), h2 = create(biz2, ItemType.BIZ_REQ, "둘");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h1, req);
        refines(h2, req);
        act(ba, req, Action.REQUEST_CONFIRM);
        act(biz1, req, Action.CONFIRM);
        assertThat(workflow.view(biz1, req).actions()).extracting(FlowView.ActionView::action).containsExactly(Action.ASK_REVISION, Action.UNCONFIRM);
        int rows = history.list(req).size();

        FlowView again = act(biz1, req, Action.CONFIRM);
        assertThat(again.status()).isEqualTo("확인요청");
        assertThat(act(ba, req, Action.REQUEST_CONFIRM).round().seq()).isEqualTo(1);
        long h = create(biz1, ItemType.BIZ_REQ, "제출할 것");
        act(biz1, h, Action.SUBMIT);
        assertThat(workflow.act(biz1, h, Action.SUBMIT, null, "작성중", null).status()).as("a second click on a stale screen").isEqualTo("제출");
        assertThat(history.list(req)).hasSize(rows);
        assertThat(statusCauses(h)).containsExactly("제출 SUBMIT");
        assertThat(queued("NOTIFY", "Answered")).hasSize(1);
    }

    /** O2: another status than the one the user acted on is 409 STALE with the view as it is now. */
    @Test
    void anActionOnAStaleStatusIs409WithTheCurrentView() {
        long req = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        act(biz1, req, Action.SUBMIT);
        act(biz1, req, Action.WITHDRAW);

        TestResponse r = session(ba).post("/api/items/" + req + "/flow", Map.of("action", "START_ANALYSIS", "seenStatus", "제출"));
        assertThat(r.status()).isEqualTo(409);
        assertThat(r.json().path("code").asString()).isEqualTo("STALE");
        assertThat(r.json().path("view").path("status").asString()).isEqualTo("작성중");
        assertThat(r.json().path("view").path("actions").isArray()).isTrue();
        assertThat(status(req)).isEqualTo("작성중");

        TestSession author = session(biz1);
        TestResponse ok = author.post("/api/items/" + req + "/flow", Map.of("action", "SUBMIT", "seenStatus", "작성중"));
        assertThat(ok.status()).isEqualTo(200);
        assertThat(ok.json().path("status").asString()).isEqualTo("제출");
        TestResponse repeat = author.post("/api/items/" + req + "/flow", Map.of("action", "SUBMIT", "seenStatus", "작성중"));
        assertThat(repeat.status()).as("O2 before STALE").isEqualTo(200);
        assertThat(author.post("/api/items/" + req + "/flow", Map.of("action", "REJECT", "seenStatus", "제출")).json().path("code").asString())
                .isEqualTo("TEXT_REQUIRED");
        TestResponse refusedRest = author.post("/api/items/" + req + "/flow", Map.of("action", "START_ANALYSIS", "seenStatus", "제출"));
        assertThat(refusedRest.status()).isEqualTo(409);
        assertThat(refusedRest.json().path("code").asString()).isEqualTo("REFUSED");
        assertThat(author.post("/api/items/" + req + "/flow", Map.of("action", "FLY", "seenStatus", "제출")).status()).isEqualTo(400);
        JsonNode view = author.get("/api/items/" + req + "/flow").json();
        assertThat(view.path("actions").get(0).path("action").asString()).isEqualTo("WITHDRAW");
    }

    /** A 확인 refers to the text the 현업 saw: an answer sent on an older version of the item is 409 STALE, and nothing is answered. */
    @Test
    void anAnswerOnATextChangedSinceIs409WithTheCurrentView() {
        long h = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h, req);
        act(ba, req, Action.REQUEST_CONFIRM);
        long seen = items.get(req).version();
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(new FieldEdit(req, "name", "고친 BA 요구사항")), List.of(), List.of(),
                List.of())).rejected()).isEmpty();

        TestSession s = session(biz1);
        for (String action : List.of("CONFIRM", "ASK_REVISION")) {
            TestResponse r = s.post("/api/items/" + req + "/flow", Map.of("action", action, "text", "보완", "seenStatus", "확인요청",
                    "seenVersion", seen));
            assertThat(r.status()).as(action).isEqualTo(409);
            assertThat(r.json().path("code").asString()).isEqualTo("STALE");
            assertThat(r.json().path("message").asString()).isEqualTo("그 사이에 내용이 바뀌었습니다. 바뀐 내용을 읽고 다시 답해 주세요.");
            assertThat(r.json().path("view").path("status").asString()).isEqualTo("확인요청");
        }
        assertThat(workflow.view(biz1, req).round().recipients()).extracting(FlowView.RecipientView::answer).containsOnlyNulls();

        TestResponse ok = s.post("/api/items/" + req + "/flow", Map.of("action", "CONFIRM", "seenStatus", "확인요청",
                "seenVersion", items.get(req).version()));
        assertThat(ok.status()).isEqualTo(200);
        assertThat(ok.json().path("status").asString()).isEqualTo("확인완료");
    }

    @Test
    void twoRecipientsAnsweringAtOnceAreBothCounted() throws Exception {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나"), h2 = create(biz2, ItemType.BIZ_REQ, "둘");
        for (int i = 0; i < 3; i++) {
            long req = create(ba, ItemType.BA_REQ, "BA 요구사항 " + i);
            refines(h1, req);
            refines(h2, req);
            act(ba, req, Action.REQUEST_CONFIRM);
            CountDownLatch go = new CountDownLatch(1);
            CompletableFuture<FlowView> a = CompletableFuture.supplyAsync(() -> await(go, () -> workflow.act(biz1, req, Action.CONFIRM, null, "확인요청", null)));
            CompletableFuture<FlowView> b = CompletableFuture.supplyAsync(() -> await(go, () -> workflow.act(biz2, req, Action.CONFIRM, null, "확인요청", null)));
            go.countDown();
            a.get(20, TimeUnit.SECONDS);
            b.get(20, TimeUnit.SECONDS);
            assertThat(status(req)).isEqualTo("확인완료");
            assertThat(workflow.view(ba, req).round().recipients()).extracting(FlowView.RecipientView::answer).containsOnly("CONFIRMED");
            assertThat(statusCauses(req)).containsExactly("확인요청 REQUEST_CONFIRM", "확인완료 AUTO:ALL_CONFIRMED");
        }
    }

    private static <T> T await(CountDownLatch go, java.util.function.Supplier<T> s) {
        try {
            go.await();
        } catch (InterruptedException e) {
            throw new IllegalStateException(e);
        }
        return s.get();
    }

    // ---- O5

    @Test
    void aDeactivatedUserIsNeverAskedAndNoLongerCounts() {
        UserPrincipal biz3 = person(Role.BUSINESS);
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나"), h2 = create(biz2, ItemType.BIZ_REQ, "둘"), h3 = create(biz3, ItemType.BIZ_REQ, "셋");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        refines(h1, req);
        refines(h2, req);
        refines(h3, req);
        assertThat(admin().patch("/api/admin/users/" + biz3.id(), Map.of("active", false)).status()).isEqualTo(200);

        FlowView asked = act(ba, req, Action.REQUEST_CONFIRM);
        assertThat(asked.round().recipients()).extracting(r -> r.user().id()).containsExactlyInAnyOrder(biz1.id(), biz2.id());

        assertThat(admin().patch("/api/admin/users/" + biz2.id(), Map.of("active", false)).status()).isEqualTo(200);
        assertThat(queued("FLOW", "RecipientLeft")).singleElement().satisfies(c -> {
            assertThat(c.path("itemId").asLong()).isEqualTo(req);
            assertThat(c.path("userId").asLong()).isEqualTo(biz2.id());
        });
        assertThat(workflow.view(ba, req).round().recipients()).filteredOn(r -> r.user().id() == biz2.id()).singleElement()
                .satisfies(r -> assertThat(r.active()).isFalse());
        assertThat(act(biz1, req, Action.CONFIRM).status()).as("the one active recipient confirmed").isEqualTo("확인완료");
    }

    /** O5: a BA 요구사항 Phase 1 left at 확인요청 has no round: it may be asked again (round 1) or cancelled. */
    @Test
    void aPhase1RequestWithoutARoundMayBeAskedAgainOrCancelled() {
        long h1 = create(biz1, ItemType.BIZ_REQ, "하나");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        long other = create(ba, ItemType.BA_REQ, "다른 것");
        refines(h1, req);
        jdbc.sql("update item set status = '확인요청' where id in (?, ?)").param(req).param(other).update();

        assertThat(workflow.view(ba, req).actions()).extracting(FlowView.ActionView::action)
                .containsExactly(Action.REQUEST_CONFIRM, Action.CANCEL_REQUEST);
        assertThat(workflow.view(biz1, req).actions()).as("nobody was asked yet").isEmpty();
        FlowView asked = act(ba, req, Action.REQUEST_CONFIRM);
        assertThat(asked.round().seq()).isEqualTo(1);
        assertThat(act(biz1, req, Action.CONFIRM).status()).isEqualTo("확인완료");
        assertThat(act(ba, other, Action.CANCEL_REQUEST).status()).isEqualTo("작성중");
    }

    @Test
    void aDeletedItemIsRefused() {
        long req = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(req), List.of(), List.of()));
        refused(() -> workflow.act(biz1, req, Action.SUBMIT, null, "작성중", null), "REFUSED", "삭제된 항목입니다.");
        assertThat(workflow.view(biz1, req).actions()).extracting(FlowView.ActionView::refusal).containsOnly("삭제된 항목입니다.");
    }

    @Test
    void theTextActionsNeedNoMoreThanACommentCanHold() {
        long req = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        act(biz1, req, Action.SUBMIT);
        assertThatThrownBy(() -> act(ba, req, Action.REJECT, "가".repeat(10_001)))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.status()).isEqualTo(HttpStatus.BAD_REQUEST));
        assertThat(status(req)).isEqualTo("제출");
    }
}
