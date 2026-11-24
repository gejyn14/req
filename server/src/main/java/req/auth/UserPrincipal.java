package req.auth;

import java.util.Set;

/** The signed-in user as controllers see it. {@code bizIds} are the 업무 assigned to the user. */
public record UserPrincipal(long id, String login, String displayName, Role role, Set<Long> bizIds,
        boolean mustChangePassword) {}
