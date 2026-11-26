package req.diagram;

import java.util.List;

/**
 * Published after the changing transaction commits. {@code nodes}: those written, at their new version. {@code name}: set
 * when a named diagram was renamed; {@code deleted}: the diagram is gone.
 */
public record DiagramChangedEvent(long projectId, long diagramId, long by, List<NodeView> nodes, String name, boolean deleted) {}
