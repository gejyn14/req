package req.diagram;

/** One node as a client sets it (PUT /api/diagrams/{id}/nodes): its whole state, so sending it again changes nothing. */
public record NodeState(long itemId, double x, double y, boolean hidden) {}
