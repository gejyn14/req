package req.link;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import req.common.ApiException;
import req.link.LinkRepository.TraceRow;
import req.link.Reach.Hop;
import req.meta.ItemType;
import req.meta.LinkType;

/**
 * 연결 보기: a breadth-first walk from one item, one query per level and direction. Upstream follows incoming and
 * downstream outgoing non-lateral links; lateral links (ERD_REL) show only as depth-1 downstream nodes without children.
 * Every link reached is shown, but each item is expanded once per direction: reached again (by another path, or back to
 * an ancestor through a cycle) it is a leaf with {@code seen} set. The walk stops at {@link #MAX_NODES} nodes in total,
 * seen leaves included.
 */
@Service
public class TraceService {

    static final int MAX_NODES = 2000;
    private static final List<LinkType> DIRECTED = Arrays.stream(LinkType.values()).filter(t -> !t.lateral()).toList();
    private static final List<LinkType> LATERAL = Arrays.stream(LinkType.values()).filter(LinkType::lateral).toList();
    private static final Comparator<TraceRow> ORDER = Comparator.comparing((TraceRow r) -> r.other().type())
            .thenComparing(r -> r.other().code()).thenComparingLong(TraceRow::linkId);

    private final LinkRepository repo;

    public TraceService(LinkRepository repo) {
        this.repo = repo;
    }

    /** {@code maxDepth} 0 means unlimited. */
    public Trace trace(long itemId, int maxDepth) {
        if (maxDepth < 0) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "깊이는 0 이상이어야 합니다.");
        ItemRef root = live(itemId);
        int[] budget = {MAX_NODES};
        boolean[] truncated = {false};
        List<TraceNode> up = walk(root, maxDepth, false, budget, truncated);
        List<TraceNode> down = walk(root, maxDepth, true, budget, truncated);
        Set<Long> ids = new HashSet<>();
        ids.add(root.id());
        collect(up, ids);
        collect(down, ids);
        return new Trace(root, up, down, truncated[0], repo.reqItemTargets(ids));
    }

    /**
     * 개발 명세's reach: every link of the item or of its {@code childIds} one hop each way (lateral ones of the item
     * itself), then the requirements above every requirement met going up, to the top. A 프로세스명세서 that describes the
     * item counts as a requirement here, so a 프로그램 has the BA 요구사항 of its 프로세스명세서. A child counts as its
     * parent, so a 테이블 has the BA 요구사항 of its 컬럼. Live items only; 404 when the item is not live.
     */
    public Reach reach(long itemId, Collection<Long> childIds) {
        ItemRef root = live(itemId);
        Set<Long> anchors = new LinkedHashSet<>(childIds);
        anchors.add(itemId);
        List<Hop> hops = new ArrayList<>();
        List<TraceRow> up = repo.level(anchors, DIRECTED, false);
        for (TraceRow r : up) hops.add(hop(r, true));
        for (TraceRow r : repo.level(anchors, DIRECTED, true)) hops.add(hop(r, false));
        for (TraceRow r : repo.lateral(itemId, LATERAL)) hops.add(hop(r, false));
        Set<Long> met = new HashSet<>(anchors);
        Set<Long> frontier = requirements(up, met);
        while (!frontier.isEmpty()) {
            List<TraceRow> above = repo.level(frontier, DIRECTED, false);
            for (TraceRow r : above) hops.add(hop(r, true));
            frontier = requirements(above, met);
        }
        return new Reach(root, hops);
    }

    /** The requirements (and 프로세스명세서 that describe what was met) among the rows' new ends not met before, now met. */
    private static Set<Long> requirements(List<TraceRow> rows, Set<Long> met) {
        Set<Long> out = new LinkedHashSet<>();
        for (TraceRow r : rows) {
            boolean above = r.other().type().kind() == ItemType.Kind.REQUIREMENT || r.type() == LinkType.DESCRIBES;
            if (above && met.add(r.other().id())) out.add(r.other().id());
        }
        return out;
    }

    private static Hop hop(TraceRow r, boolean up) {
        return new Hop(r.anchorId(), r.other(), r.type(), up, r.attrs());
    }

    private ItemRef live(long itemId) {
        return repo.liveRef(itemId).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "항목을 찾을 수 없습니다."));
    }

    /** Those of {@code ids} that a live BA 요구사항 or IT 요건 links to (REQ_ITEM): a 현행 one shows 변경. */
    public Set<Long> reqLinked(Collection<Long> ids) {
        return repo.reqItemTargets(ids);
    }

    private static void collect(List<TraceNode> nodes, Set<Long> out) {
        for (TraceNode n : nodes) {
            out.add(n.item().id());
            collect(n.children(), out);
        }
    }

    private List<TraceNode> walk(ItemRef root, int maxDepth, boolean downstream, int[] budget, boolean[] truncated) {
        List<TraceNode> top = new ArrayList<>();
        Set<Long> visited = new HashSet<>();
        visited.add(root.id());
        // The nodes of the previous level, by item id, whose children list receives the next level.
        Map<Long, List<TraceNode>> frontier = Map.of(root.id(), top);
        for (int depth = 1; !frontier.isEmpty() && (maxDepth == 0 || depth <= maxDepth); depth++) {
            List<TraceRow> rows = new ArrayList<>(repo.level(frontier.keySet(), DIRECTED, downstream));
            if (downstream && depth == 1) rows.addAll(repo.lateral(root.id(), LATERAL));
            rows.sort(ORDER);
            Map<Long, List<TraceNode>> next = new java.util.LinkedHashMap<>();
            for (TraceRow r : rows) {
                if (budget[0] == 0) {
                    truncated[0] = true;
                    return top;
                }
                budget[0]--;
                boolean seen = !visited.add(r.other().id());
                List<TraceNode> children = seen ? List.of() : new ArrayList<>();
                frontier.get(r.anchorId()).add(new TraceNode(r.other(), r.type(), r.attrs(), children, seen));
                if (!seen && !r.type().lateral()) next.put(r.other().id(), children);
            }
            frontier = next;
        }
        return top;
    }
}
