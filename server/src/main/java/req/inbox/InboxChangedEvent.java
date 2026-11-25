package req.inbox;

import java.util.Map;

/**
 * Published after a commit that wrote or read notifications: each touched user's unread count in the project now, and
 * when the commit wrote notes, each user's newest unread one (what a browser notification of a hidden tab says).
 */
public record InboxChangedEvent(long projectId, Map<Long, Integer> unreadByUser, Map<Long, NotificationView> newestByUser) {}
