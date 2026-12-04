package req.matrix;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.item.HistoryEvent;
import req.item.ItemService;
import req.link.LinkService;
import req.matrix.NotApplicableRepository.Target;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.Permissions;

/**
 * The 누락 점검's bulk actions on the rows a BA chose, each in one request and one transaction: 요구사항에 연결 (a REQ_ITEM
 * link from one BA 요구사항 to every row), and 해당 없음 with its undo. Each converges: a repeat finds nothing left to do
 * and writes nothing.
 */
@Service
public class GapActions {

    /** At most this many items per request: 요구사항 없는 신규 항목 of the whole 50,050-item project is about 7,000. */
    public static final int MAX_ITEMS = 10_000;
    public static final int MAX_REASON = 200;
    private static final Logger log = LoggerFactory.getLogger(GapActions.class);
    private static final String PICK_REQ = "BA 요구사항이나 IT 요건을 골라 주세요.";

    public record Linked(int linked) {}

    public record Changed(int changed) {}

    private final NotApplicableRepository repo;
    private final LinkService links;
    private final ItemService items;
    private final Permissions permissions;
    private final Clock clock;
    private final TransactionTemplate tx;

    GapActions(NotApplicableRepository repo, LinkService links, ItemService items, Permissions permissions, Clock clock,
            PlatformTransactionManager txManager) {
        this.repo = repo;
        this.links = links;
        this.items = items;
        this.permissions = permissions;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    /**
     * Links the BA 요구사항 or IT 요건 to each item, under {@link LinkService#addTargets}'s rules. A child whose parent is
     * among the items is not linked itself: its parent's link names it, as the 추적표 counts it.
     */
    public Linked link(UserPrincipal u, long projectId, Long reqId, List<Long> itemIds) {
        if (reqId == null) throw invalid(PICK_REQ);
        Set<Long> ids = checked(itemIds);
        return tx.execute(s -> {
            long t0 = System.nanoTime();
            Set<Long> all = new TreeSet<>(ids);
            all.add(reqId);
            Map<Long, Target> found = locked(projectId, all);
            ItemType type = found.get(reqId).type();
            if (type != ItemType.BA_REQ && type != ItemType.IT_REQ) throw invalid(PICK_REQ);
            List<Long> targets = ids.stream().filter(id -> found.get(id).parentId() == null || !ids.contains(found.get(id).parentId())).toList();
            long t1 = System.nanoTime();
            int n = links.addTargets(u, LinkType.REQ_ITEM, reqId, targets);
            log.debug("gap link {} items: lock {} ms, link {} ms", ids.size(), ms(t1 - t0), ms(System.nanoTime() - t1));
            return new Linked(n);
        });
    }

    /** Each item ends 해당 없음 for the reason (one line, trimmed). An item that already says so is left as it is. */
    public Changed setAside(UserPrincipal u, long projectId, List<Long> itemIds, String reason) {
        String why = reason == null ? "" : reason.strip();
        if (why.isEmpty()) throw invalid("사유를 적어 주세요.");
        if (why.contains("\n") || why.contains("\r")) throw invalid("사유는 한 줄로 적어 주세요.");
        if (why.length() > MAX_REASON) throw invalid("사유는 " + MAX_REASON + "자까지 쓸 수 있습니다.");
        Set<Long> ids = checked(itemIds);
        return tx.execute(s -> {
            long t0 = System.nanoTime();
            allowed(u, locked(projectId, ids).values());
            long t1 = System.nanoTime();
            Map<Long, String> was = repo.reasons(ids);
            List<Long> changed = ids.stream().filter(id -> !why.equals(was.get(id))).toList();
            long t2 = System.nanoTime();
            if (changed.isEmpty()) return new Changed(0);
            Instant now = clock.instant();
            repo.put(projectId, changed, why, u.id(), now);
            long t3 = System.nanoTime();
            items.recordEvents(u.id(), now, changed.stream().map(id -> event(id, was.get(id), why)).toList());
            log.debug("not applicable {} items, {} changed: lock and check {} ms, read {} ms, write {} ms, history {} ms", ids.size(), changed.size(),
                    ms(t1 - t0), ms(t2 - t1), ms(t3 - t2), ms(System.nanoTime() - t3));
            return new Changed(changed.size());
        });
    }

    /** 누락으로 되돌리기: each item ends with no 해당 없음; one without it is left as it is. The same people as {@link #setAside}. */
    public Changed undo(UserPrincipal u, long projectId, List<Long> itemIds) {
        Set<Long> ids = checked(itemIds);
        return tx.execute(s -> {
            allowed(u, locked(projectId, ids).values());
            Map<Long, String> was = repo.delete(ids);
            if (was.isEmpty()) return new Changed(0);
            List<HistoryEvent> events = new ArrayList<>();
            for (long id : ids) if (was.containsKey(id)) events.add(event(id, was.get(id), null));
            items.recordEvents(u.id(), clock.instant(), events);
            return new Changed(was.size());
        });
    }

    private static String ms(long nanos) {
        return "%.1f".formatted(nanos / 1e6);
    }

    private static HistoryEvent event(long itemId, String from, String to) {
        return new HistoryEvent(itemId, HistoryEvent.Kind.NOT_APPLICABLE, from == null ? null : Map.of("reason", from), to == null ? null : Map.of("reason", to),
                null);
    }

    /**
     * {@link Permissions#canSetAside} for each. An RFP 요구사항, 현업 or BA 요구사항 is never 해당 없음: it is what the others need. An IT
     * 요건 is, off 산출물 없는 IT 요건 ({@link Gap#setAsideFrom}).
     */
    private void allowed(UserPrincipal u, Collection<Target> targets) {
        for (Target t : targets) {
            if (Gap.setAsideFrom(t.type()) == null) throw invalid("RFP 요구사항과 현업·BA 요구사항은 해당 없음으로 둘 수 없습니다.");
            if (!permissions.canSetAside(u, t.bizId())) throw Permissions.forbidden();
        }
    }

    /** The items locked, each a live item of the project; 404 for any other. */
    private Map<Long, Target> locked(long projectId, Collection<Long> ids) {
        Map<Long, Target> out = new HashMap<>();
        for (Target t : repo.lock(ids)) out.put(t.id(), t);
        for (long id : ids) {
            Target t = out.get(id);
            if (t == null || !t.live() || t.projectId() != projectId) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "항목을 찾을 수 없습니다.");
        }
        return out;
    }

    private static Set<Long> checked(List<Long> itemIds) {
        if (itemIds == null || itemIds.isEmpty()) throw invalid("항목을 골라 주세요.");
        if (itemIds.size() > MAX_ITEMS) throw invalid("한 번에 " + String.format("%,d", MAX_ITEMS) + "건까지 처리할 수 있습니다.");
        if (itemIds.stream().anyMatch(Objects::isNull)) throw invalid("항목을 골라 주세요.");
        return new LinkedHashSet<>(itemIds);
    }

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", message);
    }
}
