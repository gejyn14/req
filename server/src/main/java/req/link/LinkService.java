package req.link;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.baseline.BaselineService;
import req.change.Cause;
import req.change.Origin;
import req.change.Change;
import req.change.ChangeLog;
import req.change.Summary;
import req.common.ApiException;
import req.common.Josa;
import req.item.ItemLabel;
import req.link.LinkRepository.Endpoint;
import req.link.LinkRepository.LinkRow;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.Permissions;

/**
 * Typed links between items. Every change runs in one transaction that first locks both endpoint items ({@code select ...
 * for update}, ascending id), so two writers of the same item serialize and the cardinality check cannot be raced. A
 * change writes one history row on each endpoint (field {@code link.<TYPE>}) under one batch id, queues a
 * {@link Change.Linked} in the same transaction (or its end's change, past 설계 확정: {@link #log}), and publishes a
 * {@link LinksChangedEvent} after commit. Link changes do
 * not bump the endpoints' item version: they change no item field.
 */
@Service
public class LinkService {

    private static final Set<String> CRUD_CHARS = Set.of("C", "R", "U", "D");
    private static final Set<String> CARDINALITIES = Set.of("1:1", "1:N", "N:M");
    private static final int MAX_LABEL = 100;
    private static final int MAX_NOTE = 500;

    private static final Logger log = LoggerFactory.getLogger(LinkService.class);

    private final LinkRepository repo;
    private final Permissions permissions;
    private final ApplicationEventPublisher events;
    private final ChangeLog changes;
    private final BaselineService baselines;
    private final Clock clock;
    private final TransactionTemplate tx;

    public LinkService(LinkRepository repo, Permissions permissions, ApplicationEventPublisher events, ChangeLog changes, BaselineService baselines,
            Clock clock, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.permissions = permissions;
        this.events = events;
        this.changes = changes;
        this.baselines = baselines;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    /** The caller must be able to edit either endpoint. */
    public LinkView add(UserPrincipal u, LinkType type, long fromId, long toId, Map<String, Object> attrs) {
        if (type == null) throw invalid("INVALID_REQUEST", "연결 종류가 필요합니다.");
        if (fromId == toId) throw new ApiException(HttpStatus.BAD_REQUEST, "LINK_TYPE_MISMATCH", "자기 자신과는 연결할 수 없습니다.");
        return tx.execute(status -> {
            Map<Long, Endpoint> ends = lock(fromId, toId);
            Endpoint from = ends.get(fromId), to = ends.get(toId);
            if (from == null || to == null || from.deleted() || to.deleted()) throw notFound();
            if (from.projectId() != to.projectId()) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "LINK_TYPE_MISMATCH", "다른 프로젝트의 항목과는 연결할 수 없습니다.");
            }
            requireEdit(u, from, to);
            if (!type.allows(from.type(), to.type())) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "LINK_TYPE_MISMATCH",
                        from.type().label() + "에서 " + Josa.toward(to.type().label()) + "는 '" + type.forwardLabel() + "' 연결을 만들 수 없습니다.");
            }
            Map<String, Object> clean = validate(type, from.type(), to.type(), attrs);
            Integer max = type.maxIncomingPerTarget();
            if (max != null && repo.countIncoming(type, toId) >= max) {
                throw new ApiException(HttpStatus.CONFLICT, "CARDINALITY", to.type().label() + "에는 '" + type.reverseLabel()
                        + "' 연결을 " + max + "개까지만 둘 수 있습니다.");
            }
            if (type.lateral() && repo.exists(type, toId, fromId)) throw duplicate();
            Instant now = clock.instant();
            long id = repo.insert(from.projectId(), type, fromId, toId, clean, u.id(), now).orElseThrow(LinkService::duplicate);
            repo.insertHistory(UUID.randomUUID(), u.id(), now, type, from, to, true);
            log(from.projectId(), Cause.user(u, now), List.of(new Change.Linked(type, fromId, toId, Change.LinkKind.ADDED)));
            LinkView view = repo.view(id).orElseThrow();
            publishAfterCommit(changed(from.projectId(), List.of(view), List.of()));
            return view;
        });
    }

    /**
     * A link of the type from {@code fromId} to each of {@code toIds}, all in one transaction (the caller's when it has
     * one), as {@link #add} makes one: every end locked in ascending id order, the same checks for each pair, a history row
     * on each end, the changes queued, one event after commit. A link that exists already stays as it is, so a repeat adds
     * nothing. Only for a type that is not lateral and has no per-target limit. Returns how many it added.
     */
    public int addTargets(UserPrincipal u, LinkType type, long fromId, Collection<Long> toIds) {
        if (type.lateral() || type.maxIncomingPerTarget() != null) throw new IllegalArgumentException("addTargets: " + type);
        Set<Long> targets = new TreeSet<>(toIds);
        if (targets.contains(fromId)) throw new ApiException(HttpStatus.BAD_REQUEST, "LINK_TYPE_MISMATCH", "자기 자신과는 연결할 수 없습니다.");
        Integer added = tx.execute(status -> {
            long t0 = System.nanoTime();
            Set<Long> all = new TreeSet<>(targets);
            all.add(fromId);
            Map<Long, Endpoint> ends = new LinkedHashMap<>();
            for (Endpoint e : repo.lockItems(all)) ends.put(e.id(), e);
            Endpoint from = ends.get(fromId);
            if (from == null || from.deleted()) throw notFound();
            boolean fromEditable = permissions.canEdit(u, from.type(), from.bizId(), from.createdBy());
            List<Endpoint> tos = new ArrayList<>();
            for (long id : targets) {
                Endpoint to = ends.get(id);
                if (to == null || to.deleted()) throw notFound();
                if (to.projectId() != from.projectId()) {
                    throw new ApiException(HttpStatus.BAD_REQUEST, "LINK_TYPE_MISMATCH", "다른 프로젝트의 항목과는 연결할 수 없습니다.");
                }
                if (!fromEditable && !permissions.canEdit(u, to.type(), to.bizId(), to.createdBy())) {
                    throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", NO_RIGHT);
                }
                if (!type.allows(from.type(), to.type())) {
                    throw new ApiException(HttpStatus.BAD_REQUEST, "LINK_TYPE_MISMATCH",
                            from.type().label() + "에서 " + Josa.toward(to.type().label()) + "는 '" + type.forwardLabel() + "' 연결을 만들 수 없습니다.");
                }
                tos.add(to);
            }
            Instant now = clock.instant();
            long t1 = System.nanoTime();
            Map<Long, Long> linkOf = repo.insertTargets(from.projectId(), type, fromId, targets, u.id(), now);
            long t2 = System.nanoTime();
            if (linkOf.isEmpty()) return 0;
            List<Endpoint> linked = tos.stream().filter(t -> linkOf.containsKey(t.id())).toList();
            repo.insertTargetsHistory(UUID.randomUUID(), u.id(), now, type, from, linked);
            long t3 = System.nanoTime();
            log(from.projectId(), Cause.user(u, now), linked.stream().map(t -> new Change.Linked(type, fromId, t.id(), Change.LinkKind.ADDED)).toList());
            long t4 = System.nanoTime();
            publishAfterCommit(changed(from.projectId(), repo.views(linkOf.values()), List.of()));
            long t5 = System.nanoTime();
            log.debug("addTargets {} links: lock and check {} ms, insert {} ms, history {} ms, change log {} ms, event {} ms", linkOf.size(),
                    ms(t1 - t0), ms(t2 - t1), ms(t3 - t2), ms(t4 - t3), ms(t5 - t4));
            return linkOf.size();
        });
        return added;
    }

    public void remove(UserPrincipal u, long linkId) {
        tx.executeWithoutResult(status -> {
            LinkRow first = repo.find(linkId).orElseThrow(LinkService::notFound);
            Map<Long, Endpoint> ends = lock(first.fromId(), first.toId());
            LinkView view = repo.view(linkId).orElseThrow(LinkService::notFound); // gone meanwhile
            Endpoint from = ends.get(first.fromId()), to = ends.get(first.toId());
            requireEdit(u, from, to);
            if (!mayRemove(u, first.createdBy())) throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "다른 사람이 만든 연결은 지울 수 없습니다. 이 업무의 BA에게 부탁하세요.");
            repo.delete(linkId);
            Instant now = clock.instant();
            repo.insertHistory(UUID.randomUUID(), u.id(), now, first.type(), from, to, false);
            log(first.projectId(), Cause.user(u, now), List.of(new Change.Linked(first.type(), first.fromId(), first.toId(), Change.LinkKind.REMOVED)));
            publishAfterCommit(changed(first.projectId(), List.of(), List.of(view)));
        });
    }

    /** Replaces the link's attributes. */
    public LinkView updateAttrs(UserPrincipal u, long linkId, Map<String, Object> attrs) {
        return tx.execute(status -> {
            LinkRow first = repo.find(linkId).orElseThrow(LinkService::notFound);
            Map<Long, Endpoint> ends = lock(first.fromId(), first.toId());
            if (repo.find(linkId).isEmpty()) throw notFound();
            Endpoint from = ends.get(first.fromId()), to = ends.get(first.toId());
            requireEdit(u, from, to);
            Map<String, Object> oldAttrs = repo.view(linkId).orElseThrow().attrs();
            Map<String, Object> newAttrs = validate(first.type(), from.type(), to.type(), attrs);
            repo.setAttrs(linkId, newAttrs);
            Instant now = clock.instant();
            repo.insertAttrsHistory(UUID.randomUUID(), u.id(), now, first.type(), from, to, oldAttrs, newAttrs);
            log(first.projectId(), Cause.user(u, now), List.of(new Change.Linked(first.type(), first.fromId(), first.toId(), Change.LinkKind.ATTRS)));
            LinkView view = repo.view(linkId).orElseThrow();
            publishAfterCommit(changed(first.projectId(), List.of(view), List.of()));
            return view;
        });
    }

    /** Every link touching the item whose ends are both live. 404 when there is no such item. */
    /** At most this many of {@link #usedByTargets}: the 연결 tab lists them all to pick from. */
    static final int USED_SHOWN = 100;

    /** What the requirement's 산출물 use and it does not link yet ({@link LinkRepository#usedByTargets}). */
    public List<LinkRepository.UsedBy> usedByTargets(long reqId) {
        return repo.usedByTargets(reqId, USED_SHOWN);
    }

    public LinkSet forItem(long itemId) {
        if (repo.liveRef(itemId).isEmpty()) throw notFound();
        return repo.forItem(itemId);
    }

    /** The ids of the item's links the user made: the ones a 현업 may remove. */
    public List<Long> madeBy(UserPrincipal u, long itemId) {
        if (repo.liveRef(itemId).isEmpty()) throw notFound();
        return repo.madeBy(itemId, u.id());
    }

    /** Links where either end is a live item of {@code type} and both ends are live. */
    public LinkSet forList(long projectId, ItemType type) {
        return repo.forList(projectId, type);
    }

    /** Links of the types with an end among {@code ids} and both ends live, with their ends' labels. */
    public LinkSet touching(Collection<Long> ids, Collection<LinkType> types) {
        return repo.touching(ids, types);
    }

    private Map<Long, Endpoint> lock(long a, long b) {
        Map<Long, Endpoint> out = new LinkedHashMap<>();
        for (Endpoint e : repo.lockItems(new TreeSet<>(List.of(a, b)))) out.put(e.id(), e);
        return out;
    }

    private void requireEdit(UserPrincipal u, Endpoint from, Endpoint to) {
        if (!mayEdit(u, from) && !mayEdit(u, to)) throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", NO_RIGHT);
    }

    /** Whether the user may add or remove a link with this end: one who may edit either end may. */
    boolean mayEdit(UserPrincipal u, Endpoint end) {
        return permissions.canEdit(u, end.type(), end.bizId(), end.createdBy());
    }

    /** A 현업 removing a BA's REFINES link would cut the trace and change who is asked to confirm, unseen: only their own. */
    static boolean mayRemove(UserPrincipal u, long createdBy) {
        return u.role() != Role.BUSINESS || createdBy == u.id();
    }

    /** One link {@link #write} adds or removes: its type, its ends and their codes (for the history rows). */
    record Write(LinkType type, long fromId, String fromCode, long toId, String toCode) {}

    /** What {@link #write} did: the links made and removed, with their ends' labels. */
    record Written(List<LinkView> added, List<LinkView> removed, List<ItemLabel> ends) {}

    /**
     * Removes and adds links the caller has checked by this service's rules while holding the locks of every end
     * ({@link LinkCells}), in the caller's transaction: one statement for the deletes, one for the inserts and one for the
     * history rows (one batch id), one change-log append, one event after commit. As {@link #add} and {@link #remove} do
     * it, link by link.
     */
    Written write(UserPrincipal u, long projectId, List<Long> removeIds, List<Write> removes, List<Write> adds) {
        return write(u, projectId, removeIds, removes, adds, null, Origin.USER);
    }

    /**
     * {@link #write} whose history rows carry {@code cause} (a 현행 분석 run), its change told with {@code origin} (an
     * import's: no 영향확인, no bell).
     */
    Written write(UserPrincipal u, long projectId, List<Long> removeIds, List<Write> removes, List<Write> adds, String cause, Origin origin) {
        Instant now = clock.instant();
        List<LinkView> removed = repo.deleteMany(removeIds);
        List<LinkView> added = repo.insertMany(projectId, adds.stream().map(Write::type).toList(), adds.stream().map(Write::fromId).toList(),
                adds.stream().map(Write::toId).toList(), u.id(), now);
        List<Long> items = new ArrayList<>();
        List<String> fields = new ArrayList<>(), olds = new ArrayList<>(), news = new ArrayList<>();
        List<Change.Linked> logged = new ArrayList<>();
        for (Write w : removes) {
            history(w, false, items, fields, olds, news);
            logged.add(new Change.Linked(w.type(), w.fromId(), w.toId(), Change.LinkKind.REMOVED));
        }
        for (Write w : adds) {
            history(w, true, items, fields, olds, news);
            logged.add(new Change.Linked(w.type(), w.fromId(), w.toId(), Change.LinkKind.ADDED));
        }
        if (logged.isEmpty()) return new Written(List.of(), List.of(), List.of());
        repo.insertHistoryRows(UUID.randomUUID(), u.id(), now, items, fields, olds, news, cause);
        log(projectId, new Cause(u.id(), origin, now), logged);
        LinksChangedEvent e = changed(projectId, added, removed);
        publishAfterCommit(e);
        return new Written(added, removed, e.ends());
    }

    /**
     * Queues what the links did. A person's link change on an item whose design is confirmed (a 기준선 of 설계 확정 or a
     * later 단계 keeps the item it lands on, or that item's parent) is a change of that item, told and raising 영향확인 as an
     * edit of it does, saying the link and its other end (the user's ruling of 2026-11-28). Any other stays a link
     * change: a 연결 note to the 담당 and no 영향확인 (D1), as an import's always does.
     */
    private void log(long projectId, Cause cause, List<Change.Linked> links) {
        changes.append(projectId, cause, cause.origin() == Origin.IMPORT ? links : told(projectId, links));
    }

    private List<Change> told(long projectId, List<Change.Linked> links) {
        Set<Long> ends = new TreeSet<>();
        for (Change.Linked l : links) {
            if (!l.tells()) continue;
            ends.add(l.dependent());
            ends.add(l.other());
        }
        Map<Long, LinkRepository.Placed> placed = repo.placed(ends);
        Set<Long> roots = new TreeSet<>();
        for (Change.Linked l : links) if (l.tells() && placed.containsKey(l.dependent())) roots.add(placed.get(l.dependent()).root());
        Set<Long> designed = roots.isEmpty() ? Set.of() : baselines.designConfirmed(projectId, roots);
        List<Change> out = new ArrayList<>(links.size());
        for (Change.Linked l : links) {
            LinkRepository.Placed mine = l.tells() ? placed.get(l.dependent()) : null;
            LinkRepository.Placed other = placed.get(l.other());
            if (mine == null || other == null || !designed.contains(mine.root())) {
                out.add(l);
                continue;
            }
            String what = (mine.parentId() == null ? "" : mine.code() + " ") + l.what();
            String key = mine.id() + ":link:" + l.type() + ":" + other.id() + ":" + l.kind();
            out.add(new Change.Content(mine.id(), mine.type(), mine.parentId(), Summary.of(new Summary.Line(key, what, null, other.code(), null))));
        }
        return out;
    }

    private void history(Write w, boolean added, List<Long> items, List<String> fields, List<String> olds, List<String> news) {
        String field = "link." + w.type().name();
        String toFrom = repo.endValue(w.toId(), w.toCode()), fromTo = repo.endValue(w.fromId(), w.fromCode());
        items.add(w.fromId());
        fields.add(field);
        olds.add(added ? null : toFrom);
        news.add(added ? toFrom : null);
        items.add(w.toId());
        fields.add(field);
        olds.add(added ? null : fromTo);
        news.add(added ? fromTo : null);
    }

    /** Checks the attribute keys and values for the link type and pair, and returns them normalized. */
    private static Map<String, Object> validate(LinkType type, ItemType from, ItemType to, Map<String, Object> attrs) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (attrs == null) return out;
        for (var e : attrs.entrySet()) {
            String key = e.getKey();
            Object v = e.getValue();
            if (v == null) continue;
            if (!type.attrKeys().contains(key)) throw invalidAttr("이 연결에는 '" + key + "' 속성을 쓸 수 없습니다.");
            switch (key) {
                case "crud" -> {
                    if (type != LinkType.USES || from != ItemType.PROGRAM || to != ItemType.TABLE) {
                        throw invalidAttr("CRUD는 프로그램에서 테이블로의 연결에만 쓸 수 있습니다.");
                    }
                    out.put(key, crud(v));
                }
                case "cardinality" -> {
                    if (!(v instanceof String s) || !CARDINALITIES.contains(s)) throw invalidAttr("관계 차수는 1:1, 1:N, N:M 중 하나여야 합니다.");
                    out.put(key, s);
                }
                case "label" -> {
                    if (!(v instanceof String s) || s.length() > MAX_LABEL) throw invalidAttr("관계 이름은 " + MAX_LABEL + "자까지 쓸 수 있습니다.");
                    out.put(key, s);
                }
                case "note" -> {
                    if (!(v instanceof String s)) throw invalidAttr("연결 메모는 글이어야 합니다.");
                    String note = s.strip();
                    if (note.length() > MAX_NOTE) throw invalidAttr("연결 메모는 " + MAX_NOTE + "자까지 쓸 수 있습니다.");
                    if (!note.isEmpty()) out.put(key, note);
                }
                default -> throw invalidAttr("알 수 없는 속성입니다: " + key);
            }
        }
        return out;
    }

    /** C, R, U and D in that order, each once. */
    private static String crud(Object v) {
        if (!(v instanceof String s) || s.isEmpty()) throw invalidAttr("CRUD는 C, R, U, D 중 하나 이상이어야 합니다.");
        var seen = new java.util.HashSet<String>();
        for (char c : s.toUpperCase().toCharArray()) {
            String x = String.valueOf(c);
            if (!CRUD_CHARS.contains(x)) throw invalidAttr("CRUD는 C, R, U, D 중 하나 이상이어야 합니다.");
            seen.add(x);
        }
        var sb = new StringBuilder();
        for (String x : List.of("C", "R", "U", "D")) if (seen.contains(x)) sb.append(x);
        return sb.toString();
    }

    /** The change with the labels of its links' ends, read now: an end deleted meanwhile still names its list. */
    private LinksChangedEvent changed(long projectId, List<LinkView> added, List<LinkView> removed) {
        List<LinkView> all = new ArrayList<>(added);
        all.addAll(removed);
        return new LinksChangedEvent(projectId, added, removed, repo.labels(LinkView.ends(all)));
    }

    private static String ms(long nanos) {
        return "%.1f".formatted(nanos / 1e6);
    }

    private void publishAfterCommit(LinksChangedEvent e) {
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                events.publishEvent(e);
            }
        });
    }

    private static ApiException invalid(String code, String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, code, message);
    }

    private static ApiException invalidAttr(String message) {
        return invalid("INVALID_ATTR", message);
    }

    private static ApiException duplicate() {
        return new ApiException(HttpStatus.CONFLICT, "DUPLICATE_LINK", "이미 연결되어 있습니다.");
    }

    static final String NO_RIGHT = "이 연결을 바꿀 권한이 없습니다. 이어진 두 항목 가운데 하나를 고칠 수 있는 사람이 바꿉니다.";

    private static ApiException notFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "항목을 찾을 수 없습니다.");
    }
}
