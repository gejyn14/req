package req.inbox;

import java.util.Map;

/** Published after a commit that wrote or read notifications: each touched user's unread count in the project now. */
public record InboxChangedEvent(long projectId, Map<Long, Integer> unreadByUser) {}
