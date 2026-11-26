package req.diagram;

/**
 * A diagram was made, renamed or deleted: what the type's picker lists. A 업무 view counts as made when its row is first
 * stored, so its readers start following it by id. Published after the change commits.
 */
public record DiagramListChangedEvent(Diagram diagram, boolean deleted) {}
