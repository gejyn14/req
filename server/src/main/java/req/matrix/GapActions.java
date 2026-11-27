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
     * Links the BA 요구사항 to each item, under {@link LinkService#addTargets}'s rules. A child whose parent is among the
     * items is not linked itself: its parent's link names it, as the 추적표 counts it.
     */
    public Linked link(UserPrincipal u, long projectId, Long baId, List<Long> itemIds) {
        if (baId == null) throw invalid("BA 요구사항을 골라 주세요.");
        Set<Long> ids = checked(itemIds);
        return tx.execute(s -> {
            Set<Long> all = new TreeSet<>(ids);
            all.add(baId);
            Map<Long, Target> found = locked(projectId, all);
            if (found.get(baId).type() != ItemType.BA_REQ) throw invalid("BA 요구사항을 골라 주세요.");
            List<Long> targets = ids.stream().filter(id -> found.get(id).parentId() == null || !ids.contains(found.get(id).parentId())).toList();
            return new Linked(links.addTargets(u, LinkType.REQ_ITEM, baId, targets));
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
            allowed(u, locked(projectId, ids).values());
            Map<Long, String> was = repo.reasons(ids);
            List<Long> changed = ids.stream().filter(id -> !why.equals(was.get(id))).toList();
            if (changed.isEmpty()) return new Changed(0);
            Instant now = clock.instant();
            repo.put(projectId, changed, why, u.id(), now);
            items.recordEvents(u.id(), now, changed.stream().map(id -> event(id, was.get(id), why)).toList());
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

    private static HistoryEvent event(long itemId, String from, String to) {
        return new HistoryEvent(itemId, HistoryEvent.Kind.NOT_APPLICABLE, from == null ? null : Map.of("reason", from), to == null ? null : Map.of("reason", to),
                null);
    }

    /** {@link Permissions#canSetAside} for each. A requirement is never 해당 없음: it is what the others need. */
    private void allowed(UserPrincipal u, Collection<Target> targets) {
        for (Target t : targets) {
            if (t.type().kind() == ItemType.Kind.REQUIREMENT) throw invalid("요구사항은 해당 없음으로 둘 수 없습니다.");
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
