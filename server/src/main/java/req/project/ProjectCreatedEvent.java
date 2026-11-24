package req.project;

/** Published after a project is created; Task 4 copies templates when {@code copyTemplatesFrom} is set. */
public record ProjectCreatedEvent(long projectId, Long copyTemplatesFrom) {}
