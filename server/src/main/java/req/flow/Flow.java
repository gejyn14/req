package req.flow;

import static req.flow.Flow.Round.ANY;
import static req.flow.Flow.Round.NONE_OPEN;
import static req.flow.Flow.Round.OPEN;

import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import req.common.Josa;
import req.meta.BaReqStatus;
import req.meta.BizReqStatus;
import req.meta.ItemType;
import req.meta.WorkflowStatus;
import req.template.FieldDef;

/**
 * P2 and P3 as data: which action moves which status, who may take it, what a round's answers come to, and where a
 * 현업 요구사항 settles. Pure: no Spring, no SQL. The same {@link #refusal} gates the button and the request.
 */
final class Flow {

    private Flow() {}

    /** Who may take an action. */
    enum Who { AUTHOR_OR_ADMIN, EDITING_BA_OR_ADMIN, REWRITER, WAITING_RECIPIENT, RECIPIENT, CONFIRMED_RECIPIENT }

    /** Whether the item must have an open confirmation round. */
    enum Round { ANY, NONE_OPEN, OPEN }

    /** A recipient's answer in a round; stored in {@code confirm_recipient.answer}, null for WAITING. */
    enum Answer {
        WAITING("대기"), CONFIRMED("확인"), REVISION("보완요청");

        final String label;

        Answer(String label) {
            this.label = label;
        }

        static Answer of(String stored) {
            return stored == null ? WAITING : valueOf(stored);
        }
    }

    /** How a round ended; stored in {@code confirm_round.outcome}. */
    enum Outcome {
        CONFIRMED("확인완료"), REVISION("보완요청"), CANCELLED("요청 취소");

        final String label;

        Outcome(String label) {
            this.label = label;
        }
    }

    /** Why a round opened; stored in {@code confirm_round.reason}. */
    enum Reason {
        REQUEST("확인요청"), CONTENT_CHANGED("내용 변경");

        final String label;

        Reason(String label) {
            this.label = label;
        }
    }

    /** {@code to} null: the round's answers decide (CONFIRM). */
    record Rule(Action action, Set<WorkflowStatus> from, WorkflowStatus to, Who who, Round round) {}

    /** A required part of the item left empty: its batch address ({@code biz}, {@code fields.content}) and its label. */
    record Blank(String address, String label) {}

    /** Why an action is refused; {@code blank} names the empty parts when they are the reason. */
    record Refusal(String reason, List<Blank> blank) {}

    /**
     * What decides an action, read under the item's lock. {@code label} is the stored status; {@code mine} is the user's
     * answer in the item's latest round (null when not asked in it); {@code recipients} is how many a 확인요청 would ask;
     * {@code blank} is what of the item is required and empty ({@link #blanks}).
     */
    record Facts(ItemType type, String label, boolean live, boolean admin, boolean author, boolean editingBa, boolean rewriter,
            boolean roundOpen, Answer mine, int recipients, List<Blank> blank) {

        /** A label from before Phase 2 acts as 작성중. */
        WorkflowStatus status() {
            return WorkflowStatus.of(type, label);
        }
    }

    static final Map<Action, Rule> RULES = rules(
            new Rule(Action.SUBMIT, Set.of(BizReqStatus.DRAFT), BizReqStatus.SUBMITTED, Who.AUTHOR_OR_ADMIN, ANY),
            new Rule(Action.WITHDRAW, Set.of(BizReqStatus.SUBMITTED), BizReqStatus.DRAFT, Who.AUTHOR_OR_ADMIN, ANY),
            new Rule(Action.START_ANALYSIS, Set.of(BizReqStatus.SUBMITTED), BizReqStatus.ANALYZING, Who.EDITING_BA_OR_ADMIN, ANY),
            new Rule(Action.REJECT, Set.of(BizReqStatus.SUBMITTED, BizReqStatus.ANALYZING), BizReqStatus.REJECTED, Who.EDITING_BA_OR_ADMIN, ANY),
            new Rule(Action.RESUBMIT, Set.of(BizReqStatus.REJECTED), BizReqStatus.SUBMITTED, Who.AUTHOR_OR_ADMIN, ANY),
            // 확인요청 without a round: Phase 1 left it there (O5), and asking again opens round 1.
            new Rule(Action.REQUEST_CONFIRM, Set.of(BaReqStatus.DRAFT, BaReqStatus.REVISION, BaReqStatus.REQUESTED), BaReqStatus.REQUESTED,
                    Who.REWRITER, NONE_OPEN),
            new Rule(Action.CANCEL_REQUEST, Set.of(BaReqStatus.REQUESTED), BaReqStatus.DRAFT, Who.REWRITER, ANY),
            new Rule(Action.CONFIRM, Set.of(BaReqStatus.REQUESTED), null, Who.WAITING_RECIPIENT, OPEN),
            new Rule(Action.ASK_REVISION, Set.of(BaReqStatus.REQUESTED), BaReqStatus.REVISION, Who.RECIPIENT, OPEN),
            // Until the BA acts: a content change sends the answers back to waiting or opens a new round, so the answer is
            // the latest round's only while nothing has moved past it; a 확인완료 it brought about goes back to 확인요청.
            new Rule(Action.UNCONFIRM, Set.of(BaReqStatus.REQUESTED, BaReqStatus.CONFIRMED), null, Who.CONFIRMED_RECIPIENT, ANY));

    static final String NO_RECIPIENT = "확인할 현업 요구사항 작성자가 없습니다. 이 요구사항을 현업 요구사항에 연결하세요.";
    static final String BLANK = "필수 칸이 비어 있습니다: ";

    /** The actions that hand the requirement to someone else, a BA or the 현업: refused while a required part is empty. */
    static final Set<Action> HANDS_OVER = EnumSet.of(Action.SUBMIT, Action.RESUBMIT, Action.REQUEST_CONFIRM);

    private static Map<Action, Rule> rules(Rule... rules) {
        Map<Action, Rule> m = new EnumMap<>(Action.class);
        for (Rule r : rules) m.put(r.action(), r);
        if (m.size() != Action.values().length) throw new IllegalStateException("an action without a rule");
        return m;
    }

    /** The user's actions on the item, in order, each with why it is refused now (null: allowed). */
    static List<FlowView.ActionView> offered(Facts f) {
        List<FlowView.ActionView> out = new ArrayList<>();
        for (Action a : Action.values()) {
            Rule r = RULES.get(a);
            if (a.type() != f.type() || !reaches(r, f) || !is(r.who(), f)) continue;
            out.add(new FlowView.ActionView(a, a.label(), a.needsText(), refusal(a, f).map(Refusal::reason).orElse(null)));
        }
        return out;
    }

    /** A recipient's answer (확인, 보완요청): it refers to the text the recipient read, so it is refused on a newer one. */
    static boolean answers(Action a) {
        Who who = RULES.get(a).who();
        return who == Who.WAITING_RECIPIENT || who == Who.RECIPIENT;
    }

    /** Why the action is refused now; empty when it is allowed. */
    static Optional<Refusal> refusal(Action a, Facts f) {
        Rule r = RULES.get(a);
        if (a.type() != f.type()) return because(f.type().label() + "에는 " + Josa.object("'" + a.label() + "'") + " 할 수 없습니다.");
        if (!f.live()) return because("삭제된 항목입니다.");
        if (!reaches(r, f)) return because("지금 상태(" + (f.label().isEmpty() ? "없음" : f.label()) + ")에서는 " + Josa.object("'" + a.label() + "'") + " 할 수 없습니다.");
        if (!is(r.who(), f)) return because(whoRefusal(r.who(), f));
        if (HANDS_OVER.contains(a) && !f.blank().isEmpty()) {
            return Optional.of(new Refusal(BLANK + f.blank().stream().map(Blank::label).collect(Collectors.joining(", ")), f.blank()));
        }
        if (a == Action.REQUEST_CONFIRM && f.recipients() == 0) return because(NO_RECIPIENT);
        return Optional.empty();
    }

    private static Optional<Refusal> because(String reason) {
        return Optional.of(new Refusal(reason, List.of()));
    }

    /**
     * What of a requirement is required and empty, in the order a writer meets it: the 업무 of a 현업 요구사항 (without one
     * it reaches no BA's 분석 대기), then each required field of the template its 업무 sees ({@code fields}) whose key is
     * not among {@code filled}, the keys its stored fields hold (a blank value is not stored).
     */
    static List<Blank> blanks(ItemType type, Long bizId, List<FieldDef> fields, Set<String> filled) {
        List<Blank> out = new ArrayList<>();
        if (type == ItemType.BIZ_REQ && bizId == null) out.add(new Blank("biz", "업무"));
        for (FieldDef d : fields) if (d.required() && !filled.contains(d.key())) out.add(new Blank("fields." + d.key(), d.label()));
        return out;
    }

    /**
     * O2: whether what the action would bring about already holds, so taking it again changes nothing: the status is its
     * target (확인요청 with its round open), or the user's answer in the latest round is the one it gives.
     */
    static boolean holds(Action a, Facts f) {
        if (a.type() != f.type()) return false;
        return switch (a) {
            case CONFIRM -> f.mine() == Answer.CONFIRMED;
            case ASK_REVISION -> f.mine() == Answer.REVISION;
            case UNCONFIRM -> f.mine() == Answer.WAITING;
            case REQUEST_CONFIRM -> f.roundOpen() && f.label().equals(BaReqStatus.REQUESTED.label());
            default -> f.label().equals(RULES.get(a).to().label());
        };
    }

    /**
     * P2's automatic pair, from 분석중 or 반영완료 only: 반영완료 when at least one live linked BA 요구사항 exists and every
     * one is 확인완료, else 분석중. Empty when the item is in neither state or stays where it is.
     */
    static Optional<BizReqStatus> settle(BizReqStatus current, Collection<BaReqStatus> linkedLive) {
        if (current != BizReqStatus.ANALYZING && current != BizReqStatus.REFLECTED) return Optional.empty();
        boolean all = !linkedLive.isEmpty() && linkedLive.stream().allMatch(s -> s == BaReqStatus.CONFIRMED);
        BizReqStatus to = all ? BizReqStatus.REFLECTED : BizReqStatus.ANALYZING;
        return to == current ? Optional.empty() : Optional.of(to);
    }

    /**
     * Where a round's answers have come to, counting only the recipients still active (O5): REVISION at a 보완요청,
     * CONFIRMED once at least one active recipient remains and every one answered 확인; empty while it waits.
     */
    static Optional<Outcome> outcome(Collection<Answer> activeAnswers) {
        if (activeAnswers.contains(Answer.REVISION)) return Optional.of(Outcome.REVISION);
        if (!activeAnswers.isEmpty() && activeAnswers.stream().allMatch(x -> x == Answer.CONFIRMED)) return Optional.of(Outcome.CONFIRMED);
        return Optional.empty();
    }

    private static boolean reaches(Rule r, Facts f) {
        boolean round = switch (r.round()) {
            case ANY -> true;
            case NONE_OPEN -> !f.roundOpen();
            case OPEN -> f.roundOpen();
        };
        return round && r.from().contains(f.status());
    }

    private static boolean is(Who w, Facts f) {
        return switch (w) {
            case AUTHOR_OR_ADMIN -> f.author() || f.admin();
            case EDITING_BA_OR_ADMIN -> f.editingBa() || f.admin();
            case REWRITER -> f.rewriter();
            case WAITING_RECIPIENT -> f.mine() == Answer.WAITING;
            case RECIPIENT -> f.mine() == Answer.WAITING || f.mine() == Answer.CONFIRMED;
            case CONFIRMED_RECIPIENT -> f.mine() == Answer.CONFIRMED;
        };
    }

    private static String whoRefusal(Who w, Facts f) {
        return switch (w) {
            case AUTHOR_OR_ADMIN -> "작성자나 관리자만 할 수 있습니다.";
            case EDITING_BA_OR_ADMIN -> "이 업무를 맡은 BA나 관리자만 할 수 있습니다.";
            case REWRITER -> "이 요구사항을 고칠 수 있는 사람만 할 수 있습니다.";
            case WAITING_RECIPIENT -> f.mine() == Answer.CONFIRMED ? "이미 확인했습니다." : "확인을 요청받은 사람만 답할 수 있습니다.";
            case RECIPIENT -> "확인을 요청받은 사람만 답할 수 있습니다.";
            case CONFIRMED_RECIPIENT -> "확인한 사람만 취소할 수 있습니다.";
        };
    }
}
