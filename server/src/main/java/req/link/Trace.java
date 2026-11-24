package req.link;

import java.util.List;

/** 연결 보기 of one item: what leads to it (upstream) and what it leads to (downstream). */
public record Trace(ItemRef root, List<TraceNode> upstream, List<TraceNode> downstream, boolean truncated) {}
