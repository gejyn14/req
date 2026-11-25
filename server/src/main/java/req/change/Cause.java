package req.change;

import java.time.Instant;
import req.auth.UserPrincipal;

/** Who caused a change and how. Reactions to it act as the same actor and keep its origin. */
public record Cause(long actorId, Origin origin, Instant at) {

    public static Cause user(UserPrincipal u, Instant at) {
        return new Cause(u.id(), Origin.USER, at);
    }
}
