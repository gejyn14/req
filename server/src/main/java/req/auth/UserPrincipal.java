package req.auth;

import java.util.Set;

/** The signed-in user as controllers see it. {@code bizIds} stays empty until 업무 exist (Task 3). */
public record UserPrincipal(long id, String login, String displayName, Role role, Set<Long> bizIds,
        boolean mustChangePassword) {}
