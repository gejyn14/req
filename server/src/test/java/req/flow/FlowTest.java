package req.flow;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;

import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.Test;
import req.flow.Flow.Answer;
import req.flow.Flow.Facts;
import req.flow.Flow.Outcome;
import req.meta.BaReqStatus;
import req.meta.BizReqStatus;
import req.meta.FieldType;
import req.meta.ItemType;
import req.template.FieldDef;

/** P2 and P3 as tables: every action against every state and role fact, the settle pair and a round's outcome. */
class FlowTest {

    private static final String OLD = "검토중"; // a Phase 1 label the enums do not know

    /** Everyone at once: author, admin, an editing BA, a rewriter, waiting in an open round, with recipients. */
    private static Facts all(ItemType type, String label, boolean roundOpen) {
        return new Facts(type, label, true, true, true, true, true, roundOpen, roundOpen ? Answer.WAITING : null, 2, List.of());
    }

    private static Facts with(ItemType type, String label, boolean admin, boolean author, boolean editingBa, boolean rewriter) {
        return new Facts(type, label, true, admin, author, editingBa, rewriter, false, null, 1, List.of());
    }

    private static Facts recipient(Answer mine, boolean roundOpen) {
        return new Facts(ItemType.BA_REQ, "확인요청", true, false, false, false, false, roundOpen, mine, 0, List.of());
    }

    private static Optional<String> reason(Action a, Facts f) {
        return Flow.refusal(a, f).map(Flow.Refusal::reason);
    }

    private static List<String> allowedFrom(Action a, List<String> labels, boolean roundOpen) {
        List<String> out = new ArrayList<>();
        for (String l : labels) if (reason(a, all(a.type(), l, roundOpen)).isEmpty()) out.add(l);
        return out;
    }

    @Test
    void eachRuleBelongsToItsActionsTypeAndEveryActionHasOne() {
        assertThat(Flow.RULES).containsOnlyKeys(Action.values());
        Flow.RULES.forEach((a, r) -> {
            assertThat(r.action()).isEqualTo(a);
            assertThat(r.from()).allSatisfy(s -> assertThat(s.type()).isEqualTo(a.type()));
            if (r.to() != null) assertThat(r.to().type()).isEqualTo(a.type());
        });
    }

    /** P2: from which 현업 요구사항 states each action goes; a label the enums do not know acts as 작성중. */
    @Test
    void eachBizActionMovesFromItsStatesOnly() {
        List<String> labels = new ArrayList<>(BizReqStatus.labels());
        labels.add(OLD);
        labels.add("");
        Map<Action, List<String>> expected = Map.of(
                Action.SUBMIT, List.of("작성중", OLD, ""),
                Action.WITHDRAW, List.of("제출"),
                Action.START_ANALYSIS, List.of("제출"),
                Action.REJECT, List.of("제출", "분석중"),
                Action.RESUBMIT, List.of("반려"));
        expected.forEach((a, from) -> assertThat(allowedFrom(a, labels, false)).as("%s", a).isEqualTo(from));
        assertThat(Flow.RULES.get(Action.SUBMIT).to()).isEqualTo(BizReqStatus.SUBMITTED);
        assertThat(Flow.RULES.get(Action.WITHDRAW).to()).isEqualTo(BizReqStatus.DRAFT);
        assertThat(Flow.RULES.get(Action.START_ANALYSIS).to()).isEqualTo(BizReqStatus.ANALYZING);
        assertThat(Flow.RULES.get(Action.REJECT).to()).isEqualTo(BizReqStatus.REJECTED);
        assertThat(Flow.RULES.get(Action.RESUBMIT).to()).isEqualTo(BizReqStatus.SUBMITTED);
    }

    /** P3 and O5: from which BA 요구사항 states each action goes, with and without an open round. */
    @Test
    void eachBaActionMovesFromItsStatesOnly() {
        List<String> labels = new ArrayList<>(BaReqStatus.labels());
        labels.add(OLD);
        assertThat(allowedFrom(Action.REQUEST_CONFIRM, labels, false)).as("확인요청 with no round is Phase 1's: ask again")
                .containsExactly("작성중", "확인요청", "보완요청", OLD);
        assertThat(allowedFrom(Action.REQUEST_CONFIRM, labels, true)).isEmpty();
        assertThat(allowedFrom(Action.CANCEL_REQUEST, labels, false)).containsExactly("확인요청");
        assertThat(allowedFrom(Action.CANCEL_REQUEST, labels, true)).containsExactly("확인요청");
        assertThat(allowedFrom(Action.CONFIRM, labels, true)).containsExactly("확인요청");
        assertThat(allowedFrom(Action.CONFIRM, labels, false)).isEmpty();
        assertThat(allowedFrom(Action.ASK_REVISION, labels, true)).containsExactly("확인요청");
        assertThat(allowedFrom(Action.ASK_REVISION, labels, false)).isEmpty();
        assertThat(Flow.RULES.get(Action.CONFIRM).to()).as("the round decides").isNull();
    }

    /** P2: the author or ADMIN submits, withdraws, resubmits; an editing BA or ADMIN analyzes and rejects. */
    @Test
    void whoMayTakeEachBizAction() {
        Facts author = with(ItemType.BIZ_REQ, "", false, true, false, true);
        Facts admin = with(ItemType.BIZ_REQ, "", true, false, false, true);
        Facts ba = with(ItemType.BIZ_REQ, "", false, false, true, false);
        Facts other = with(ItemType.BIZ_REQ, "", false, false, false, false);
        record Case(Action a, String label, Facts f, Optional<String> refusal) {}
        record From(Action a, String label) {}
        String byAuthor = "작성자나 관리자만 할 수 있습니다.", byBa = "이 업무를 맡은 BA나 관리자만 할 수 있습니다.";
        List<Case> cases = new ArrayList<>();
        for (From x : List.of(new From(Action.SUBMIT, "작성중"), new From(Action.WITHDRAW, "제출"), new From(Action.RESUBMIT, "반려"))) {
            cases.add(new Case(x.a, x.label, author, Optional.empty()));
            cases.add(new Case(x.a, x.label, admin, Optional.empty()));
            cases.add(new Case(x.a, x.label, ba, Optional.of(byAuthor)));
            cases.add(new Case(x.a, x.label, other, Optional.of(byAuthor)));
        }
        for (From x : List.of(new From(Action.START_ANALYSIS, "제출"), new From(Action.REJECT, "제출"), new From(Action.REJECT, "분석중"))) {
            cases.add(new Case(x.a, x.label, ba, Optional.empty()));
            cases.add(new Case(x.a, x.label, admin, Optional.empty()));
            cases.add(new Case(x.a, x.label, author, Optional.of(byBa)));
            cases.add(new Case(x.a, x.label, other, Optional.of(byBa)));
        }
        for (Case c : cases) {
            Facts f = new Facts(c.f.type(), c.label, true, c.f.admin(), c.f.author(), c.f.editingBa(), c.f.rewriter(), false, null, 0, List.of());
            assertThat(reason(c.a, f)).as("%s from %s by %s", c.a, c.label, c.f).isEqualTo(c.refusal);
        }
    }

    /** P3: anyone who may rewrite the BA 요구사항 asks and cancels; only a recipient answers, for themself. */
    @Test
    void whoMayTakeEachBaAction() {
        Facts rewriter = new Facts(ItemType.BA_REQ, "작성중", true, false, false, true, true, false, null, 1, List.of());
        Facts reader = new Facts(ItemType.BA_REQ, "작성중", true, false, true, true, false, false, null, 1, List.of());
        assertThat(reason(Action.REQUEST_CONFIRM, rewriter)).isEmpty();
        assertThat(reason(Action.REQUEST_CONFIRM, reader)).contains("이 요구사항을 고칠 수 있는 사람만 할 수 있습니다.");
        Facts asked = new Facts(ItemType.BA_REQ, "확인요청", true, false, false, true, true, true, null, 0, List.of());
        assertThat(reason(Action.CANCEL_REQUEST, asked)).isEmpty();
        assertThat(reason(Action.CONFIRM, asked)).as("not a recipient, though a rewriter").contains("확인을 요청받은 사람만 답할 수 있습니다.");
        assertThat(reason(Action.ASK_REVISION, asked)).contains("확인을 요청받은 사람만 답할 수 있습니다.");
        Facts adminNotAsked = new Facts(ItemType.BA_REQ, "확인요청", true, true, false, false, true, true, null, 0, List.of());
        assertThat(reason(Action.CONFIRM, adminNotAsked)).as("nobody answers for another, ADMIN neither").isPresent();

        assertThat(reason(Action.CONFIRM, recipient(Answer.WAITING, true))).isEmpty();
        assertThat(reason(Action.CONFIRM, recipient(Answer.CONFIRMED, true))).contains("이미 확인했습니다.");
        assertThat(reason(Action.ASK_REVISION, recipient(Answer.WAITING, true))).isEmpty();
        assertThat(reason(Action.ASK_REVISION, recipient(Answer.CONFIRMED, true))).as("O5: 확인 may become 보완요청").isEmpty();
        assertThat(reason(Action.CONFIRM, recipient(Answer.WAITING, false))).as("the round closed").isPresent();
    }

    @Test
    void aRequestWithNobodyToAskIsRefusedWithWhy() {
        Facts none = new Facts(ItemType.BA_REQ, "작성중", true, false, false, true, true, false, null, 0, List.of());
        assertThat(reason(Action.REQUEST_CONFIRM, none)).contains(Flow.NO_RECIPIENT);
        assertThat(Flow.offered(none)).extracting(FlowView.ActionView::action, FlowView.ActionView::refusal)
                .containsExactly(tuple(Action.REQUEST_CONFIRM, Flow.NO_RECIPIENT));
    }

    /** 제출, 재제출 and 확인요청 wait for the required parts; the actions that take a requirement back or answer it do not. */
    @Test
    void anEmptyRequiredPartStopsOnlyTheActionsThatHandTheRequirementOver() {
        List<FieldDef> fields = List.of(new FieldDef("content", "요구 내용", FieldType.RICH_TEXT, Map.of(), true, null),
                new FieldDef("requester_dept", "요청 부서", FieldType.TEXT, Map.of(), false, null),
                new FieldDef("basis", "요청 근거", FieldType.TEXT, Map.of(), true, 7L));
        List<Flow.Blank> blank = Flow.blanks(ItemType.BIZ_REQ, null, fields, Set.of("requester_dept"));
        assertThat(blank).containsExactly(new Flow.Blank("biz", "업무"), new Flow.Blank("fields.content", "요구 내용"),
                new Flow.Blank("fields.basis", "요청 근거"));
        assertThat(Flow.blanks(ItemType.BIZ_REQ, 7L, fields, Set.of("content", "basis"))).isEmpty();
        assertThat(Flow.blanks(ItemType.BA_REQ, null, fields, Set.of("content", "basis"))).as("a BA 요구사항 may lack 업무").isEmpty();

        Facts draft = new Facts(ItemType.BIZ_REQ, "작성중", true, false, true, false, true, false, null, 0, blank);
        assertThat(Flow.refusal(Action.SUBMIT, draft)).contains(new Flow.Refusal("필수 칸이 비어 있습니다: 업무, 요구 내용, 요청 근거", blank));
        Facts rejected = new Facts(ItemType.BIZ_REQ, "반려", true, false, true, false, true, false, null, 0, blank);
        assertThat(reason(Action.RESUBMIT, rejected)).contains("필수 칸이 비어 있습니다: 업무, 요구 내용, 요청 근거");
        Facts submitted = new Facts(ItemType.BIZ_REQ, "제출", true, false, true, false, true, false, null, 0, blank);
        assertThat(reason(Action.WITHDRAW, submitted)).isEmpty();
        Facts stranger = new Facts(ItemType.BIZ_REQ, "작성중", true, false, false, false, false, false, null, 0, blank);
        assertThat(Flow.refusal(Action.SUBMIT, stranger)).as("who comes first").contains(new Flow.Refusal("작성자나 관리자만 할 수 있습니다.", List.of()));

        List<Flow.Blank> body = List.of(new Flow.Blank("fields.content", "요구사항"));
        Facts ba = new Facts(ItemType.BA_REQ, "작성중", true, false, false, true, true, false, null, 0, body);
        assertThat(reason(Action.REQUEST_CONFIRM, ba)).as("the text before whom to ask").contains("필수 칸이 비어 있습니다: 요구사항");
        Facts asked = new Facts(ItemType.BA_REQ, "확인요청", true, false, false, true, true, true, null, 0, body);
        assertThat(reason(Action.CANCEL_REQUEST, asked)).isEmpty();
    }

    @Test
    void aDeletedItemOrAnotherTypeIsRefused() {
        Facts deleted = new Facts(ItemType.BIZ_REQ, "작성중", false, true, true, false, true, false, null, 0, List.of());
        assertThat(reason(Action.SUBMIT, deleted)).contains("삭제된 항목입니다.");
        assertThat(reason(Action.CONFIRM, all(ItemType.BIZ_REQ, "작성중", false))).isPresent();
        assertThat(reason(Action.SUBMIT, all(ItemType.BA_REQ, "작성중", false))).isPresent();
        assertThat(Flow.offered(all(ItemType.GOAL, "작성중", false))).isEmpty();
    }

    /** What the drawer shows: the actions whose state and role fit, the refused ones with their reason. */
    @Test
    void offeredListsTheActionsWhoseStateAndRoleFit() {
        assertThat(Flow.offered(with(ItemType.BIZ_REQ, "제출", true, false, false, true)))
                .extracting(FlowView.ActionView::action, FlowView.ActionView::label, FlowView.ActionView::needsText, FlowView.ActionView::refusal)
                .containsExactly(tuple(Action.WITHDRAW, "회수", false, null), tuple(Action.START_ANALYSIS, "분석 시작", false, null),
                        tuple(Action.REJECT, "반려", true, null));
        assertThat(Flow.offered(with(ItemType.BIZ_REQ, "작성중", false, false, true, false))).as("a BA has nothing to do with a draft").isEmpty();
        assertThat(Flow.offered(recipient(Answer.WAITING, true))).extracting(FlowView.ActionView::action)
                .containsExactly(Action.CONFIRM, Action.ASK_REVISION);
        assertThat(Flow.offered(recipient(Answer.CONFIRMED, true))).extracting(FlowView.ActionView::action)
                .as("one who confirmed may still ask for changes, or take the 확인 back").containsExactly(Action.ASK_REVISION, Action.UNCONFIRM);
        assertThat(Flow.offered(recipient(Answer.REVISION, false))).isEmpty();
    }

    /** O2: taking an action whose outcome already holds changes nothing. */
    @Test
    void anActionHoldsWhenItsOutcomeIsAlreadyThere() {
        assertThat(Flow.holds(Action.SUBMIT, all(ItemType.BIZ_REQ, "제출", false))).isTrue();
        assertThat(Flow.holds(Action.SUBMIT, all(ItemType.BIZ_REQ, "분석중", false))).isFalse();
        assertThat(Flow.holds(Action.WITHDRAW, all(ItemType.BIZ_REQ, "작성중", false))).isTrue();
        assertThat(Flow.holds(Action.REJECT, all(ItemType.BIZ_REQ, "반려", false))).isTrue();
        assertThat(Flow.holds(Action.REQUEST_CONFIRM, all(ItemType.BA_REQ, "확인요청", true))).isTrue();
        assertThat(Flow.holds(Action.REQUEST_CONFIRM, all(ItemType.BA_REQ, "확인요청", false))).as("Phase 1's, no round yet").isFalse();
        assertThat(Flow.holds(Action.CANCEL_REQUEST, all(ItemType.BA_REQ, "작성중", false))).isTrue();
        assertThat(Flow.holds(Action.CONFIRM, recipient(Answer.CONFIRMED, true))).isTrue();
        assertThat(Flow.holds(Action.CONFIRM, recipient(Answer.CONFIRMED, false))).as("the round it completed").isTrue();
        assertThat(Flow.holds(Action.CONFIRM, recipient(Answer.WAITING, true))).isFalse();
        assertThat(Flow.holds(Action.ASK_REVISION, recipient(Answer.REVISION, false))).isTrue();
        assertThat(Flow.holds(Action.ASK_REVISION, recipient(Answer.CONFIRMED, true))).isFalse();
        assertThat(Flow.holds(Action.SUBMIT, all(ItemType.BA_REQ, "제출", false))).isFalse();
    }

    /** P2 as the first roll-up, unchanged from Flow.settle: 분석중 and 반영완료 follow the live linked BA 요구사항; no other state moves. */
    @Test
    void settleTable() {
        Rollup settle = Rollup.ROLLUPS.getFirst();
        assertThat(settle.parent()).isEqualTo(ItemType.BIZ_REQ);
        List<BaReqStatus> none = List.of();
        List<BaReqStatus> confirmed = List.of(BaReqStatus.CONFIRMED, BaReqStatus.CONFIRMED);
        List<BaReqStatus> mixed = List.of(BaReqStatus.CONFIRMED, BaReqStatus.REQUESTED);
        assertThat(settle(settle, BizReqStatus.ANALYZING, confirmed)).contains(BizReqStatus.REFLECTED.label());
        assertThat(settle(settle, BizReqStatus.ANALYZING, mixed)).isEmpty();
        assertThat(settle(settle, BizReqStatus.ANALYZING, none)).isEmpty();
        assertThat(settle(settle, BizReqStatus.REFLECTED, confirmed)).isEmpty();
        assertThat(settle(settle, BizReqStatus.REFLECTED, mixed)).contains(BizReqStatus.ANALYZING.label());
        assertThat(settle(settle, BizReqStatus.REFLECTED, none)).as("its last BA 요구사항 deleted or unlinked").contains(BizReqStatus.ANALYZING.label());
        for (BizReqStatus other : EnumSet.of(BizReqStatus.DRAFT, BizReqStatus.SUBMITTED, BizReqStatus.REJECTED)) {
            for (List<BaReqStatus> bas : List.of(none, confirmed, mixed)) assertThat(settle(settle, other, bas)).as("%s", other).isEmpty();
        }
        assertThat(settle.why(List.of("확인완료"))).isEqualTo("BA 요구사항이 모두 확인완료입니다.");
        assertThat(settle.why(List.of("확인완료", "작성중"))).isEqualTo("확인완료가 아닌 BA 요구사항이 있습니다.");
    }

    /** RFP 요구사항: 완료 once every 현업 요구사항 is 반영완료 or 반려, back to 진행중 when one reopens; without any it stays. */
    @Test
    void goalTable() {
        Rollup goal = Rollup.ROLLUPS.get(1);
        assertThat(goal.parent()).isEqualTo(ItemType.GOAL);
        assertThat(goal.decide("진행중", List.of("반영완료", "반려"))).contains("완료");
        assertThat(goal.decide("진행중", List.of("반영완료", "분석중"))).isEmpty();
        assertThat(goal.decide("완료", List.of("반영완료", "분석중"))).as("one reopened").contains("진행중");
        assertThat(goal.decide("완료", List.of())).as("no 현업 요구사항: as a person set it").isEmpty();
        assertThat(goal.decide("진행중", List.of())).isEmpty();
        assertThat(goal.decide("보류", List.of("반영완료"))).as("a status the project added").isEmpty();
        assertThat(goal.why(List.of("반영완료", "반려"))).isEqualTo("현업 요구사항이 모두 반영완료 또는 반려입니다.");
    }

    private static Optional<String> settle(Rollup rule, BizReqStatus current, List<BaReqStatus> bas) {
        return rule.decide(current.label(), bas.stream().map(BaReqStatus::label).toList());
    }

    /** P3 and O5: a 보완요청 ends the round; 확인 from every active recipient completes it; else it waits. */
    @Test
    void outcomeTable() {
        assertThat(Flow.outcome(List.of(Answer.CONFIRMED, Answer.CONFIRMED))).contains(Outcome.CONFIRMED);
        assertThat(Flow.outcome(List.of(Answer.CONFIRMED, Answer.WAITING))).isEmpty();
        assertThat(Flow.outcome(List.of(Answer.CONFIRMED, Answer.REVISION))).contains(Outcome.REVISION);
        assertThat(Flow.outcome(List.of(Answer.WAITING, Answer.REVISION))).contains(Outcome.REVISION);
        assertThat(Flow.outcome(List.of(Answer.WAITING))).isEmpty();
        assertThat(Flow.outcome(List.of())).as("nobody active left: the round waits for a cancel").isEmpty();
        assertThat(Set.of(Outcome.values())).hasSize(3);
    }
}
