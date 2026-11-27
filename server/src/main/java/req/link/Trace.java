package req.link;

import java.util.List;
import java.util.Set;

/**
 * 연결 보기 of one item: what leads to it (upstream) and what it leads to (downstream). {@code reqLinked}: the items of
 * the trace, root included, that a live BA 요구사항 or IT 요건 links to (REQ_ITEM), so a 현행 one among them shows 변경.
 */
public record Trace(ItemRef root, List<TraceNode> upstream, List<TraceNode> downstream, boolean truncated, Set<Long> reqLinked) {}
