package req.inbox;

import java.util.List;

/** One page of the bell, newest first; {@code next} is the cursor of the page after it, null on the last. */
public record InboxPage(List<NotificationView> items, String next, int unread) {}
