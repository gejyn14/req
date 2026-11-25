package req.change;

import java.util.List;

/** One queue row as a lane handler gets it. */
public record Queued(long id, long projectId, Cause cause, List<Change> changes) {}
