package req.link;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import req.common.ApiException;
import req.link.LinkRepository.TraceRow;
import req.meta.LinkType;

/**
 * 연결 보기: a breadth-first walk from one item, one query per level and direction. Upstream follows incoming and
 * downstream outgoing non-lateral links; lateral links (ERD_REL) show only as depth-1 downstream nodes without children.
 * Each item appears once per direction, and the walk stops at {@link #MAX_NODES} nodes in total.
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
        ItemRef root = repo.liveRef(itemId).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "항목을 찾을 수 없습니다."));
        int[] budget = {MAX_NODES};
        boolean[] truncated = {false};
        List<TraceNode> up = walk(root, maxDepth, false, budget, truncated);
        List<TraceNode> down = walk(root, maxDepth, true, budget, truncated);
        return new Trace(root, up, down, truncated[0]);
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
                if (visited.contains(r.other().id())) continue;
                if (budget[0] == 0) {
                    truncated[0] = true;
                    return top;
                }
                budget[0]--;
                visited.add(r.other().id());
                var children = new ArrayList<TraceNode>();
                frontier.get(r.anchorId()).add(new TraceNode(r.other(), r.type(), r.attrs(), children));
                if (!r.type().lateral()) next.put(r.other().id(), children);
            }
            frontier = next;
        }
        return top;
    }
}
