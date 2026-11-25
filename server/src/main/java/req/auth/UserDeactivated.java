package req.auth;

/** The admin {@code actorId} turned the user {@code userId} inactive; published after the change is stored. */
public record UserDeactivated(long actorId, long userId) {}
