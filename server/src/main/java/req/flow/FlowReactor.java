package req.flow;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;
import req.change.Cause;
import req.change.Change;
import req.change.ChangeLog;
import req.change.Lane;
import req.change.LaneHandler;
import req.change.Origin;
import req.change.Queued;
import req.flow.Flow.Answer;
import req.flow.Flow.Outcome;
import req.flow.Flow.Reason;
import req.flow.FlowRepository.FlowItem;
import req.flow.FlowRepository.RecipientRow;
import req.flow.FlowRepository.RoundRow;
import req.item.HistoryEvent;
import req.item.ItemService;
import req.item.StatusWrite;
import req.meta.BaReqStatus;
import req.meta.BizReqStatus;
import req.meta.ItemType;
import req.meta.LinkType;
import req.meta.WorkflowStatus;

/**
 * The FLOW lane: the automatic transitions that follow from a committed change of another row (P2, P3, P3a, O5). The
 * only writer of them. One pass locks every item it may write in one ascending statement, then decides from what it
 * reads under those locks, so passes converge whatever order the rows come in and however often one repeats. A
 * reaction acts as the actor of the change it follows and keeps its origin: an import's reactions notify nobody.
 *
 * <ul>
 *   <li>BA content changed while 확인완료: a new round with the recipients recomputed, or 작성중 without any (P3).
 *   <li>BA content changed while 확인요청: the open round's answers go back to waiting (P3a).
 *   <li>A waiting recipient deactivated or made 조회: the round completes when every recipient who still answers confirmed (O5).
 *   <li>A REFINES link added to a 현업 요구사항 at 제출: 분석중 (P2).
 *   <li>A 현업 요구사항 at 분석중 or 반영완료 whose BA 요구사항 changed: {@link Flow#settle} (P2).
 * </ul>
 */
@Component
class FlowReactor implements LaneHandler {

    private final FlowRepository repo;
    private final ItemService items;
    private final ChangeLog changes;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    FlowReactor(FlowRepository repo, ItemService items, ChangeLog changes, ApplicationEventPublisher events, Clock clock) {
        this.repo = repo;
        this.items = items;
        this.changes = changes;
        this.events = events;
        this.clock = clock;
    }

    @Override
    public Lane lane() {
        return Lane.FLOW;
    }

    /** What one actor's reactions in one project write and queue. */
    private record Key(long projectId, long actorId, Origin origin) {}

    private static final class Plan {
        final List<StatusWrite> writes = new ArrayList<>();
        final List<HistoryEvent> history = new ArrayList<>();
        final List<Change> queued = new ArrayList<>();
    }

    @Override
    public void handle(List<Queued> rows) {
        Map<Long, Queued> named = new HashMap<>(); // each item, the latest row that named it
        Set<Long> contentBa = new TreeSet<>();
        Set<Long> leftBa = new TreeSet<>();
        Set<Long> settleBa = new TreeSet<>();
        Set<Long> settleBiz = new TreeSet<>();
        Map<Long, Set<Long>> added = new TreeMap<>(); // 현업 요구사항 -> the BA 요구사항 a REFINES link to it was added from
        for (Queued q : rows) {
            for (Change c : q.changes()) {
                switch (c) {
                    case Change.Content x when x.type() == ItemType.BA_REQ -> name(named, q, contentBa, x.itemId());
                    case Change.Deleted x when x.type() == ItemType.BA_REQ -> name(named, q, settleBa, x.itemId());
                    case Change.Restored x when x.type() == ItemType.BA_REQ -> name(named, q, settleBa, x.itemId());
                    case Change.Status x when x.type() == ItemType.BA_REQ -> name(named, q, settleBa, x.itemId());
                    case Change.Status x when x.type() == ItemType.BIZ_REQ -> name(named, q, settleBiz, x.itemId());
                    case Change.Linked x when x.type() == LinkType.REFINES && x.kind() != Change.LinkKind.ATTRS -> {
                        name(named, q, settleBiz, x.fromId());
                        if (x.kind() == Change.LinkKind.ADDED) added.computeIfAbsent(x.fromId(), k -> new TreeSet<>()).add(x.toId());
                    }
                    case Change.RecipientLeft x -> name(named, q, leftBa, x.itemId());
                    default -> { }
                }
            }
        }
        Map<Long, List<Long>> bizOf = repo.refinesBizOf(settleBa);
        for (var e : bizOf.entrySet()) {
            for (long biz : e.getValue()) {
                settleBiz.add(biz);
                Queued q = named.get(e.getKey());
                named.merge(biz, q, (a, b) -> a.id() >= b.id() ? a : b);
            }
        }
        Set<Long> ids = new TreeSet<>(contentBa);
        ids.addAll(leftBa);
        ids.addAll(added.keySet());
        ids.addAll(settleBiz);
        if (ids.isEmpty()) return;
        Map<Long, FlowItem> locked = new HashMap<>();
        for (FlowItem it : repo.lock(ids)) locked.put(it.id(), it); // the one lock statement of the pass, ascending

        Instant now = clock.instant();
        Map<Key, Plan> plans = new LinkedHashMap<>();
        Map<Long, String> baTo = new HashMap<>(); // the BA statuses this pass writes, for the settle below
        List<FlowItem> roundsChanged = new ArrayList<>();
        for (long id : contentBa) {
            FlowItem ba = live(locked.get(id), ItemType.BA_REQ);
            if (ba == null) continue;
            Queued q = named.get(id);
            Plan plan = plan(plans, ba, q);
            Optional<RoundRow> round = repo.latestRound(id);
            WorkflowStatus st = WorkflowStatus.of(ItemType.BA_REQ, ba.label());
            if (st == BaReqStatus.CONFIRMED) {
                List<Long> recipients = repo.recipients(id, q.cause().actorId());
                BaReqStatus to = recipients.isEmpty() ? BaReqStatus.DRAFT : BaReqStatus.REQUESTED;
                if (!recipients.isEmpty()) {
                    long r = repo.openRound(ba.projectId(), id, q.cause().actorId(), now, Reason.CONTENT_CHANGED.name(), recipients, null);
                    int seq = round.map(x -> x.seq() + 1).orElse(1);
                    plan.history.add(new HistoryEvent(id, HistoryEvent.Kind.ROUND, null,
                            WorkflowService.roundEvent(seq, Reason.CONTENT_CHANGED, recipients), Auto.CONTENT_CHANGED.cause()));
                    plan.queued.add(new Change.RoundOpened(id, r, recipients));
                    roundsChanged.add(ba);
                }
                plan.writes.add(new StatusWrite(id, to.label(), Auto.CONTENT_CHANGED.cause()));
                baTo.put(id, to.label());
            } else if (st == BaReqStatus.REQUESTED && round.isPresent() && round.get().open()) {
                List<Long> cleared = repo.clearAnswers(round.get().id());
                if (cleared.isEmpty()) continue;
                Map<String, Object> was = new LinkedHashMap<>();
                was.put("round", round.get().seq());
                was.put("users", cleared);
                plan.history.add(new HistoryEvent(id, HistoryEvent.Kind.ANSWER, was, null, Auto.CONTENT_CHANGED.cause()));
                plan.queued.add(new Change.AnswersReset(id, round.get().id(), cleared));
                roundsChanged.add(ba);
            }
        }
        for (long id : leftBa) {
            FlowItem ba = live(locked.get(id), ItemType.BA_REQ);
            if (ba == null || baTo.containsKey(id) || WorkflowStatus.of(ItemType.BA_REQ, ba.label()) != BaReqStatus.REQUESTED) continue;
            Optional<RoundRow> round = repo.latestRound(id).filter(RoundRow::open);
            if (round.isEmpty()) continue;
            List<Answer> active = repo.recipientsOf(round.get().id()).stream().filter(RecipientRow::answers).map(r -> Answer.of(r.answer())).toList();
            if (Flow.outcome(active).orElse(null) != Outcome.CONFIRMED) continue;
            repo.close(round.get().id(), Outcome.CONFIRMED, now);
            plan(plans, ba, named.get(id)).writes.add(new StatusWrite(id, BaReqStatus.CONFIRMED.label(), Auto.ALL_CONFIRMED.cause()));
            baTo.put(id, BaReqStatus.CONFIRMED.label());
            roundsChanged.add(ba);
        }
        Set<Long> analyzing = new HashSet<>();
        for (var e : added.entrySet()) {
            FlowItem biz = live(locked.get(e.getKey()), ItemType.BIZ_REQ);
            if (biz == null || WorkflowStatus.of(ItemType.BIZ_REQ, biz.label()) != BizReqStatus.SUBMITTED) continue;
            if (e.getValue().stream().noneMatch(ba -> repo.refinesLive(biz.id(), ba))) continue;
            plan(plans, biz, named.get(biz.id())).writes.add(new StatusWrite(biz.id(), BizReqStatus.ANALYZING.label(), Auto.REFINES_ADDED.cause()));
            analyzing.add(biz.id()); // it settles on the next pass, from the Status change this write queues
        }
        settleBiz.removeAll(analyzing);
        Map<Long, Map<Long, String>> linked = repo.liveLinkedBa(settleBiz);
        for (long id : settleBiz) {
            FlowItem biz = live(locked.get(id), ItemType.BIZ_REQ);
            if (biz == null) continue;
            List<BaReqStatus> bas = new ArrayList<>();
            linked.get(id).forEach((ba, label) -> bas.add((BaReqStatus) WorkflowStatus.of(ItemType.BA_REQ, baTo.getOrDefault(ba, label))));
            BizReqStatus current = (BizReqStatus) WorkflowStatus.of(ItemType.BIZ_REQ, biz.label());
            Flow.settle(current, bas).ifPresent(to ->
                    plan(plans, biz, named.get(id)).writes.add(new StatusWrite(id, to.label(), Auto.ROLLUP.cause())));
        }

        plans.forEach((k, plan) -> {
            Cause cause = new Cause(k.actorId(), k.origin(), now);
            WorkflowService.write(items, cause, k.projectId(), plan.writes, plan.history);
            if (!plan.queued.isEmpty()) changes.append(k.projectId(), cause, plan.queued);
        });
        // A BA 요구사항 whose round or status moved: its drawers, and those of the 현업 요구사항 whose 진행 줄 counts it.
        Map<Long, FlowItem> told = new LinkedHashMap<>();
        for (FlowItem ba : roundsChanged) told.put(ba.id(), ba);
        for (long id : baTo.keySet()) told.putIfAbsent(id, live(locked.get(id), ItemType.BA_REQ));
        for (FlowItem ba : told.values()) {
            if (ba == null) continue;
            WorkflowService.publishAfterCommit(events, new FlowChangedEvent(ba.projectId(), ba.type(), ba.parentId(), ba.id(), repo.liveRefined(ba.id())));
        }
    }

    private static void name(Map<Long, Queued> named, Queued q, Set<Long> into, long itemId) {
        into.add(itemId);
        named.merge(itemId, q, (a, b) -> a.id() >= b.id() ? a : b);
    }

    private static Plan plan(Map<Key, Plan> plans, FlowItem it, Queued q) {
        return plans.computeIfAbsent(new Key(it.projectId(), q.cause().actorId(), q.cause().origin()), k -> new Plan());
    }

    /** The item when it exists, is live and has the type; else null. */
    private static FlowItem live(FlowItem it, ItemType type) {
        return it != null && it.live() && it.type() == type ? it : null;
    }
}
