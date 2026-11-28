package req.auth;

/**
 * The user {@code userId} answers no 확인요청 any more: the admin {@code actorId} turned them inactive or gave them a role
 * that only reads. Published after the change is stored.
 */
public record UserLeftRounds(long actorId, long userId) {}
