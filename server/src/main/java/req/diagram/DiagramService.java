package req.diagram;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemDto;
import req.item.ItemService;
import req.item.NewItem;
import req.item.Rejection;
import req.link.LinkService;
import req.link.LinkSet;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.Permissions;
import req.project.ProjectRepository;

/**
 * 논리 ERD and 물리 ERD (P4a). A diagram stores where items sit and which it shows; the items, their 속성 or 컬럼 and their
 * links stay in the lists, and a box added here is a list row made by {@link ItemService#apply} like any other.
 *
 * <p>Everyone signed in reads every diagram. Arranging one (its nodes, a box added to it, its name) needs the right to add
 * an item of its type in its 업무 ({@link Permissions#canCreate}); a diagram without a 업무 is arranged by ADMIN alone.
 * Writes of one diagram's nodes take turns on its row and stamp the nodes with its new version, and each change is
 * published after commit as a {@link DiagramChangedEvent}.
 */
@Service
public class DiagramService {

    static final Set<ItemType> TYPES = Set.of(ItemType.ENTITY, ItemType.TABLE);
    static final Set<LinkType> LINKS = Set.of(LinkType.ERD_REL, LinkType.MAPS);
    public static final int MAX_NODES = 5_000;
    static final double MAX_COORD = 10_000_000;
    private static final int MAX_NAME = 100;

    private final DiagramRepository repo;
    private final ItemService items;
    private final LinkService links;
    private final ProjectRepository projects;
    private final Permissions permissions;
    private final ApplicationEventPublisher events;
    private final TransactionTemplate tx;

    public DiagramService(DiagramRepository repo, ItemService items, LinkService links, ProjectRepository projects, Permissions permissions,
            ApplicationEventPublisher events, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.items = items;
        this.links = links;
        this.projects = projects;
        this.permissions = permissions;
        this.events = events;
        this.tx = new TransactionTemplate(txManager);
    }

    public Optional<Diagram> find(long id) {
        return repo.find(id);
    }

    public boolean canArrange(UserPrincipal u, Diagram d) {
        return permissions.canCreate(u, d.type(), d.bizId());
    }

    public List<Diagram> named(long projectId, ItemType type) {
        return repo.named(projectId, requireType(type));
    }

    public Diagram create(UserPrincipal u, long projectId, ItemType type, String name, Long bizId) {
        requireType(type);
        String n = requireName(name);
        if (bizId != null) requireBiz(projectId, bizId);
        else if (!projects.exists(projectId)) throw notFound("프로젝트를 찾을 수 없습니다.");
        if (!permissions.canCreate(u, type, bizId)) throw Permissions.forbidden();
        Diagram d = repo.find(repo.insertNamed(projectId, type, bizId, n, u.id())).orElseThrow();
        events.publishEvent(new DiagramListChangedEvent(d, false));
        return d;
    }

    public Diagram rename(UserPrincipal u, long id, String name) {
        String n = requireName(name);
        Diagram d = named(id);
        requireArrange(u, d);
        repo.rename(id, n);
        events.publishEvent(new DiagramChangedEvent(d.projectId(), id, u.id(), List.of(), n, false));
        Diagram renamed = repo.find(id).orElseThrow();
        events.publishEvent(new DiagramListChangedEvent(renamed, false));
        return renamed;
    }

    public void delete(UserPrincipal u, long id) {
        Diagram d = named(id);
        requireArrange(u, d);
        repo.delete(id);
        events.publishEvent(new DiagramChangedEvent(d.projectId(), id, u.id(), List.of(), null, true));
        events.publishEvent(new DiagramListChangedEvent(d, true));
    }

    /** The 업무 view of the type: its row, or one with no id while nobody has arranged it. Reading stores nothing. */
    public Diagram bizView(long projectId, ItemType type, long bizId) {
        requireType(type);
        requireBiz(projectId, bizId);
        return repo.bizView(projectId, type, bizId).orElseGet(() -> Diagram.unstored(projectId, type, bizId));
    }

    /** The 업무 view's row, stored by the first who may arrange it, before its first write; a client then follows it by id. */
    public Diagram storeBizView(UserPrincipal u, long projectId, ItemType type, long bizId) {
        requireType(type);
        requireBiz(projectId, bizId);
        if (!permissions.canCreate(u, type, bizId)) throw Permissions.forbidden();
        boolean made = repo.insertBizView(projectId, type, bizId, u.id());
        Diagram d = repo.bizView(projectId, type, bizId).orElseThrow();
        if (made) events.publishEvent(new DiagramListChangedEvent(d, false));
        return d;
    }

    public DiagramPayload bizPayload(long projectId, ItemType type, long bizId) {
        return payload(bizView(projectId, type, bizId));
    }

    public DiagramPayload payload(long id) {
        return payload(repo.find(id).orElseThrow(() -> notFound("다이어그램을 찾을 수 없습니다.")));
    }

    private DiagramPayload payload(Diagram d) {
        List<NodeView> nodes = d.id() == null ? List.of() : repo.liveNodes(d.id());
        List<ItemDto> shown;
        if (d.bizView()) {
            Set<Long> hidden = d.id() == null ? Set.of() : repo.hiddenItems(d.id());
            shown = items.inBiz(d.projectId(), d.type(), d.bizId()).stream().filter(i -> !hidden.contains(i.id())).toList();
        } else {
            shown = items.live(nodes.stream().filter(n -> !n.hidden()).map(NodeView::itemId).toList());
        }
        List<Long> ids = shown.stream().map(ItemDto::id).toList();
        List<ItemDto> children = items.children(ids).values().stream().flatMap(List::stream).toList();
        LinkSet linked = links.touching(ids, LINKS);
        return new DiagramPayload(d, nodes, shown, children, linked.links(), linked.ends());
    }

    /**
     * Sets each node's whole state, so a retry changes nothing more. Every item must be of the diagram's type in its project;
     * one sent to the 휴지통 meanwhile is passed over.
     */
    public List<NodeView> place(UserPrincipal u, long id, List<NodeState> nodes) {
        if (nodes == null || nodes.isEmpty()) return List.of();
        if (nodes.size() > MAX_NODES) throw invalid("한 번에 " + MAX_NODES + "개까지 옮길 수 있습니다.");
        Map<Long, NodeState> byItem = new LinkedHashMap<>();
        for (NodeState n : nodes) {
            if (!Double.isFinite(n.x()) || !Double.isFinite(n.y()) || Math.abs(n.x()) > MAX_COORD || Math.abs(n.y()) > MAX_COORD) {
                throw invalid("위치가 올바르지 않습니다.");
            }
            byItem.put(n.itemId(), n);
        }
        return tx.execute(status -> {
            Diagram d = repo.find(id).orElseThrow(() -> notFound("다이어그램을 찾을 수 없습니다."));
            requireArrange(u, d);
            Map<Long, Boolean> live = repo.ofType(d.projectId(), d.type(), byItem.keySet());
            if (live.size() < byItem.size()) throw invalid("이 다이어그램에 둘 수 없는 항목입니다.");
            List<NodeState> kept = byItem.values().stream().filter(n -> live.get(n.itemId())).toList();
            return write(u, d, kept);
        });
    }

    /**
     * A box added on the diagram: a new list row of its type in its 업무 (the user's first when it has none), placed at x, y.
     * A blank code gets the type's automatic one.
     */
    public BoxView addBox(UserPrincipal u, long id, String name, String code, double x, double y) {
        String n = name == null ? "" : name.strip();
        String c = code == null ? "" : code.strip();
        if (n.isEmpty()) throw invalid("이름을 입력하세요.");
        if (!Double.isFinite(x) || !Double.isFinite(y) || Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD) throw invalid("위치가 올바르지 않습니다.");
        return tx.execute(status -> {
            Diagram d = repo.find(id).orElseThrow(() -> notFound("다이어그램을 찾을 수 없습니다."));
            requireArrange(u, d);
            Map<String, Object> values = new LinkedHashMap<>();
            values.put("name", n);
            if (!c.isEmpty()) values.put("code", c);
            if (d.bizId() != null) values.put("biz", d.bizId());
            BatchResult r = items.apply(u, d.projectId(), new Batch(List.of(new NewItem(d.type(), null, null, values)), null, null, null, null));
            if (!r.rejected().isEmpty()) {
                Rejection why = r.rejected().getFirst();
                HttpStatus refusal = "FORBIDDEN".equals(why.code()) ? HttpStatus.FORBIDDEN : HttpStatus.BAD_REQUEST;
                throw new ApiException(refusal, why.code(), why.message());
            }
            long itemId = r.createdIds().getFirst();
            ItemDto item = r.changed().stream().filter(i -> i.id() == itemId).findFirst().orElseThrow();
            NodeView node = write(u, d, List.of(new NodeState(itemId, x, y, false))).getFirst();
            return new BoxView(item, node);
        });
    }

    /** A box added on a diagram: the list row made and where it sits. */
    public record BoxView(ItemDto item, NodeView node) {}

    private List<NodeView> write(UserPrincipal u, Diagram d, List<NodeState> nodes) {
        if (nodes.isEmpty()) return List.of();
        long version = repo.bump(d.id());
        List<NodeView> written = repo.upsert(d.id(), nodes, version);
        DiagramChangedEvent e = new DiagramChangedEvent(d.projectId(), d.id(), u.id(), written, null, false);
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                events.publishEvent(e);
            }
        });
        return written;
    }

    private Diagram named(long id) {
        Diagram d = repo.find(id).orElseThrow(() -> notFound("다이어그램을 찾을 수 없습니다."));
        if (d.bizView()) throw invalid("업무 다이어그램은 이름을 바꾸거나 지울 수 없습니다.");
        return d;
    }

    private void requireArrange(UserPrincipal u, Diagram d) {
        if (!canArrange(u, d)) throw Permissions.forbidden();
    }

    private void requireBiz(long projectId, long bizId) {
        if (projects.bizById(projectId, bizId).isEmpty()) throw invalid("알 수 없는 업무입니다.");
    }

    private static ItemType requireType(ItemType type) {
        if (type == null || !TYPES.contains(type)) throw invalid("다이어그램은 엔터티나 테이블만 그립니다.");
        return type;
    }

    private static String requireName(String name) {
        String n = name == null ? "" : name.strip();
        if (n.isEmpty()) throw invalid("이름을 입력하세요.");
        if (n.length() > MAX_NAME) throw invalid("이름은 " + MAX_NAME + "자까지 쓸 수 있습니다.");
        return n;
    }

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_DIAGRAM", message);
    }

    private static ApiException notFound(String message) {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
    }
}
