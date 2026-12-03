package req.flow;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.Role;
import req.auth.UserLeftRounds;
import req.auth.UserPrincipal;
import req.change.Cause;
import req.change.Change;
import req.change.ChangeLog;
import req.change.Origin;
import req.comment.CommentService;
import req.common.ApiException;
import req.flow.Flow.Answer;
import req.flow.Flow.Facts;
import req.flow.Flow.Outcome;
import req.flow.Flow.Reason;
import req.flow.FlowRepository.FlowItem;
import req.flow.FlowRepository.RecipientRow;
import req.flow.FlowRepository.RoundRow;
import req.item.BatchResult;
import req.item.HistoryEvent;
import req.item.ItemDto;
import req.item.ItemService;
import req.item.StatusWrite;
import req.impact.ImpactService;
import req.impact.ImpactView;
import req.meta.BaReqStatus;
import req.meta.ItemType;
import req.project.Permissions;
import req.template.FieldDef;
import req.template.TemplateService;

/**
 * The workflow actions of 현업 and BA 요구사항 (P2, P3): what a user may do to an item now ({@link #view}) and doing it
 * ({@link #act}). An action locks its one item row and changes nothing else of another item; what follows for other
 * items (a 현업 요구사항 settling) is {@link FlowReactor}'s, from the Status change the write queues.
 */
@Service
public class WorkflowService {

    static final String NOT_FOUND = "항목을 찾을 수 없습니다.";
    static final String TEXT_CHANGED = "그 사이에 내용이 바뀌었습니다. 바뀐 내용을 읽고 다시 답해 주세요.";
    /** The longest 한마디 of a 확인요청 (V36). */
    static final int NOTE_MAX = 2000;
    private static final Logger log = LoggerFactory.getLogger(WorkflowService.class);

    private final FlowRepository repo;
    private final ProgressReader progress;
    private final BuildReader builds;
    private final ItemService items;
    private final CommentService comments;
    private final ImpactService impact;
    private final Permissions permissions;
    private final TemplateService templates;
    private final ChangeLog changes;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final TransactionTemplate tx;

    public WorkflowService(FlowRepository repo, ProgressReader progress, BuildReader builds, ItemService items, CommentService comments,
            ImpactService impact, Permissions permissions, TemplateService templates, ChangeLog changes, ApplicationEventPublisher events,
            Clock clock, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.progress = progress;
        this.builds = builds;
        this.items = items;
        this.comments = comments;
        this.impact = impact;
        this.permissions = permissions;
        this.templates = templates;
        this.changes = changes;
        this.events = events;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    /** Any item, deleted or not; 404 when there is none. */
    public FlowView view(UserPrincipal u, long itemId) {
        return tx.execute(s -> viewOf(u, snapshot(u, repo.find(itemId).orElseThrow(WorkflowService::notFound), null)));
    }

    /**
     * One action in one transaction, under the item's row lock, retried as {@link ItemService#apply} is while that lock is
     * busy (503 BUSY past the deadline). O2: when what the action brings about already holds it writes nothing and
     * answers the view; otherwise 409 STALE (with the view) when the status is no longer {@code seenStatus}, or when an
     * answer's item is no longer at {@code seenVersion} (a 확인 refers to the text the 현업 saw), 409 REFUSED with
     * {@link Flow#refusal}'s reason (and {@code missing}, the addresses of the empty required parts, when they are why),
     * 400 TEXT_REQUIRED. A null {@code seenStatus} or {@code seenVersion} is not checked.
     */
    public FlowView act(UserPrincipal u, long itemId, Action action, String text, String seenStatus, Long seenVersion) {
        return act(u, itemId, action, text, seenStatus, seenVersion, null);
    }

    /**
     * {@code recipients}: for 확인요청, whom it asks instead of the writers of what the item refines (any active user but
     * the actor and a 조회 user; 400 INVALID_RECIPIENT otherwise); {@code text} is then its 한마디, which may be empty.
     */
    public FlowView act(UserPrincipal u, long itemId, Action action, String text, String seenStatus, Long seenVersion, List<Long> recipients) {
        String body = text == null ? "" : text.strip();
        if (action.needsText() && body.isEmpty()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "TEXT_REQUIRED", action == Action.REJECT ? "반려 사유를 적어 주세요." : "보완할 내용을 적어 주세요.");
        }
        if (action == Action.REQUEST_CONFIRM && body.length() > NOTE_MAX) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "TEXT_TOO_LONG", "한마디는 " + NOTE_MAX + "자까지 씁니다.");
        }
        List<Long> chosen = action == Action.REQUEST_CONFIRM && recipients != null ? recipients.stream().distinct().toList() : null;
        if (chosen != null && (chosen.isEmpty() || chosen.contains(u.id()) || !repo.askable(chosen).containsAll(chosen))) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_RECIPIENT", "받는 사람을 다시 고르세요. 나, 조회나 PM 사용자, 비활성 사용자는 받을 수 없습니다.");
        }
        items.withLockRetry(status -> {
            FlowItem it = repo.lock(List.of(itemId)).stream().findFirst().orElseThrow(WorkflowService::notFound);
            Snapshot s = snapshot(u, it, chosen);
            if (Flow.holds(action, s.facts)) return null;
            if (seenStatus != null && !seenStatus.equals(it.label())) {
                throw new ApiException(HttpStatus.CONFLICT, "STALE", "그 사이에 상태가 바뀌었습니다(" + display(it.label()) + ").",
                        Map.of("view", viewOf(u, s)));
            }
            if (seenVersion != null && Flow.answers(action) && seenVersion != it.version()) {
                throw new ApiException(HttpStatus.CONFLICT, "STALE", TEXT_CHANGED, Map.of("view", viewOf(u, s)));
            }
            Flow.refusal(action, s.facts).ifPresent(why -> {
                throw new ApiException(HttpStatus.CONFLICT, "REFUSED", why.reason(),
                        why.blank().isEmpty() ? Map.of() : Map.of("missing", why.blank().stream().map(Flow.Blank::address).toList()));
            });
            take(u, it, s, action, body, chosen);
            return null;
        });
        return view(u, itemId);
    }

    /** O5: the rounds that waited for a user who answers no more (deactivated, or made 조회) may be complete now; FlowReactor decides. */
    @EventListener
    public void onLeft(UserLeftRounds e) {
        try {
            tx.executeWithoutResult(s -> {
                Map<Long, List<Change>> byProject = new LinkedHashMap<>();
                for (FlowRepository.Waiting w : repo.waitingFor(e.userId())) {
                    byProject.computeIfAbsent(w.projectId(), p -> new ArrayList<>()).add(new Change.RecipientLeft(w.itemId(), e.userId()));
                }
                Cause cause = new Cause(e.actorId(), Origin.USER, clock.instant());
                byProject.forEach((p, list) -> changes.append(p, cause, list));
            });
        } catch (RuntimeException ex) {
            log.error("Could not queue the rounds that waited for user {}, who answers no more", e.userId(), ex);
        }
    }

    // ---- one action

    private void take(UserPrincipal u, FlowItem it, Snapshot s, Action action, String body, List<Long> chosen) {
        Instant now = clock.instant();
        Cause cause = Cause.user(u, now);
        Flow.Rule rule = Flow.RULES.get(action);
        String why = action.name();
        List<HistoryEvent> history = new ArrayList<>();
        List<Change> queued = new ArrayList<>();
        String to = rule.to() == null ? null : rule.to().label();
        RoundRow open = s.round.filter(RoundRow::open).orElse(null);
        switch (action) {
            case SUBMIT, WITHDRAW, START_ANALYSIS, RESUBMIT -> { }
            case REJECT -> comments.create(u, it.id(), null, action.comment(body));
            case REQUEST_CONFIRM -> {
                List<Long> recipients = chosen != null ? chosen : repo.recipients(it.id(), u.id());
                String note = body.isEmpty() ? null : body;
                long round = repo.openRound(it.projectId(), it.id(), u.id(), now, Reason.REQUEST.name(), recipients, note);
                int seq = s.round.map(r -> r.seq() + 1).orElse(1);
                history.add(new HistoryEvent(it.id(), HistoryEvent.Kind.ROUND, null, roundEvent(seq, Reason.REQUEST, recipients), why));
                queued.add(new Change.RoundOpened(it.id(), round, recipients, note));
            }
            case CANCEL_REQUEST -> {
                if (open != null) repo.close(open.id(), Outcome.CANCELLED, now);
            }
            case CONFIRM, ASK_REVISION -> {
                boolean confirmed = action == Action.CONFIRM;
                Long commentId = confirmed ? null : comments.create(u, it.id(), null, action.comment(body)).comments().getFirst().id();
                repo.answer(open.id(), u.id(), confirmed ? Answer.CONFIRMED : Answer.REVISION, commentId, now);
                history.add(new HistoryEvent(it.id(), HistoryEvent.Kind.ANSWER, null,
                        answerEvent(open.seq(), u.id(), confirmed ? Answer.CONFIRMED : Answer.REVISION), why));
                Optional<Outcome> outcome = Flow.outcome(activeAnswers(open.id()));
                outcome.ifPresent(o -> repo.close(open.id(), o, now));
                to = outcome.map(o -> o == Outcome.CONFIRMED ? BaReqStatus.CONFIRMED.label() : BaReqStatus.REVISION.label()).orElse(null);
                why = outcome.map(o -> o == Outcome.CONFIRMED ? Auto.ALL_CONFIRMED.cause() : Auto.CHANGES_REQUESTED.cause()).orElse(why);
                queued.add(new Change.Answered(it.id(), open.id(), open.requestedBy(), confirmed, outcome.isPresent()));
            }
            case UNCONFIRM -> {
                RoundRow latest = s.round.orElseThrow();
                repo.unanswer(latest.id(), u.id());
                if (!latest.open()) {
                    repo.reopen(latest.id());
                    to = BaReqStatus.REQUESTED.label();
                }
                history.add(new HistoryEvent(it.id(), HistoryEvent.Kind.ANSWER, null, answerEvent(latest.seq(), u.id(), Answer.WAITING), why));
                queued.add(new Change.Unconfirmed(it.id(), latest.id(), latest.requestedBy()));
            }
        }
        List<StatusWrite> writes = to == null ? List.of() : List.of(new StatusWrite(it.id(), to, why));
        write(items, cause, it.projectId(), writes, history);
        if (!queued.isEmpty()) changes.append(it.projectId(), cause, queued);
        if (it.type() == ItemType.BA_REQ) {
            publishAfterCommit(events, new FlowChangedEvent(it.projectId(), it.type(), it.parentId(), it.id(), repo.liveRefined(it.id())));
        }
    }

    /** The answers of the round's recipients who still answer (O5: a deactivated one, or one made 조회, no longer counts). */
    private List<Answer> activeAnswers(long roundId) {
        return repo.recipientsOf(roundId).stream().filter(RecipientRow::answers).map(r -> Answer.of(r.answer())).toList();
    }

    /** Through {@link ItemService#applyFlow}, the one writer of these statuses; a refusal there is a bug, not a user error. */
    static void write(ItemService items, Cause cause, long projectId, List<StatusWrite> writes, List<HistoryEvent> history) {
        if (writes.isEmpty() && history.isEmpty()) return;
        BatchResult r = items.applyFlow(cause, projectId, writes, history);
        if (!r.rejected().isEmpty()) throw new IllegalStateException("the flow's status write was refused: " + r.rejected());
    }

    static Map<String, Object> roundEvent(int seq, Reason reason, List<Long> recipients) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("round", seq);
        m.put("reason", reason.name());
        m.put("recipients", recipients);
        return m;
    }

    private static Map<String, Object> answerEvent(int seq, long userId, Answer answer) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("round", seq);
        m.put("user", userId);
        m.put("answer", answer.name());
        return m;
    }

    static void publishAfterCommit(ApplicationEventPublisher events, Object e) {
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                events.publishEvent(e);
            }
        });
    }

    // ---- what the user may do now

    private FlowView viewOf(UserPrincipal u, Snapshot s) {
        long id = s.item().id();
        ItemType type = s.item().type();
        BuildReader.Build build = BuildReader.BUILT.contains(type) ? builds.of(List.of(id)).getOrDefault(id, new BuildReader.Build(0, 0)) : null;
        return s.view(impact.view(u, id), type == ItemType.BIZ_REQ ? progress.of(List.of(id)).get(id) : null, build);
    }

    /** The item as one user sees it: the facts that decide each action, the latest round, and what it refines when asked. */
    private record Snapshot(FlowItem item, Facts facts, Optional<RoundRow> round, List<RecipientRow> recipients, FlowRepository repo,
            List<FlowView.Origin> origins, List<FlowView.UserRef> wouldAsk, List<String> changed) {

        FlowView view(ImpactView impact, Progress progress, BuildReader.Build build) {
            boolean workflow = item.type().hasWorkflow();
            List<FlowView.ActionView> actions = workflow ? Flow.offered(facts) : List.of();
            FlowView.Ask ask = actions.stream().anyMatch(a -> a.action() == Action.REQUEST_CONFIRM) ? new FlowView.Ask(wouldAsk) : null;
            return new FlowView(item.id(), item.status(), actions, round.map(this::roundView).orElse(null), impact, progress, origins, ask,
                    changed, build);
        }

        private FlowView.RoundView roundView(RoundRow r) {
            List<FlowView.RecipientView> rs = recipients.stream()
                    .map(x -> {
                        Answer a = Answer.of(x.answer());
                        return new FlowView.RecipientView(new FlowView.UserRef(x.userId(), x.name()), x.answer(), a.label, x.answeredAt(), x.active(),
                                x.left());
                    })
                    .toList();
            String outcome = r.outcome() == null ? null : Outcome.valueOf(r.outcome()).label;
            return new FlowView.RoundView(r.id(), r.seq(), new FlowView.UserRef(r.requestedBy(), repo.userName(r.requestedBy())), r.requestedAt(),
                    r.reason(), Reason.valueOf(r.reason()).label, r.open(), outcome, rs, r.note());
        }
    }

    /** {@code chosen}: whom a 확인요청 being taken asks, or null for the writers of what the item refines. */
    private Snapshot snapshot(UserPrincipal u, FlowItem it, List<Long> chosen) {
        Optional<RoundRow> round = it.type() == ItemType.BA_REQ ? repo.latestRound(it.id()) : Optional.empty();
        List<RecipientRow> recipients = round.map(r -> repo.recipientsOf(r.id())).orElse(List.of());
        // A reader (조회, PM): one asked before their role changed does not answer, and the BA takes the request back.
        Answer mine = !u.role().writes() ? null
                : recipients.stream().filter(r -> r.userId() == u.id()).findFirst().map(r -> Answer.of(r.answer())).orElse(null);
        boolean roundOpen = round.map(RoundRow::open).orElse(false);
        boolean admin = u.role() == Role.ADMIN;
        boolean editing = permissions.canEdit(u, it.type(), it.bizId(), it.createdBy());
        boolean rewriter = permissions.canRewrite(u, it.type(), it.bizId(), it.createdBy(), it.ownerIds());
        boolean asking = it.type() == ItemType.BA_REQ && !roundOpen && rewriter;
        List<FlowView.UserRef> wouldAsk = asking && chosen == null ? repo.recipientRefs(it.id(), u.id()) : List.of();
        List<FieldDef> fields = it.type().hasWorkflow() ? templates.resolve(it.projectId(), it.type(), it.bizId()).fields() : List.of();
        List<Flow.Blank> blank = it.type().hasWorkflow() ? Flow.blanks(it.type(), it.bizId(), fields, repo.filled(it.id())) : List.of();
        Facts f = new Facts(it.type(), it.label(), it.live(), admin, it.createdBy() == u.id(), u.role() == Role.BA && editing, rewriter,
                roundOpen, mine, !asking ? 0 : chosen != null ? chosen.size() : wouldAsk.size(), blank);
        List<String> changed = round.isPresent() && (asking || mine != null) ? changedLabels(repo.changedSinceFirstRound(it.id()), fields) : List.of();
        List<FlowView.Origin> origins = mine == null ? List.of() : repo.liveRefined(it.id()).stream().map(id -> {
            ItemDto o = items.get(id);
            return new FlowView.Origin(o.id(), o.code(), o.name(), o.fields().get("content"));
        }).toList();
        return new Snapshot(it, f, round, recipients, repo, origins, wouldAsk, changed);
    }

    /** The changed addresses by label, the name first, then the fields in the template's order. */
    private static List<String> changedLabels(Set<String> addresses, List<FieldDef> fields) {
        List<String> out = new ArrayList<>();
        if (addresses.contains("name")) out.add("이름");
        for (FieldDef d : fields) if (addresses.contains("fields." + d.key())) out.add(d.label());
        return out;
    }

    private static String display(String label) {
        return label.isEmpty() ? "없음" : label;
    }

    static ApiException notFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", NOT_FOUND);
    }
}
