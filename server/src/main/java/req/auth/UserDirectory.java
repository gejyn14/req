package req.auth;

import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import req.common.ApiException;

/** Active users by id, cached. Call {@link #invalidate} whenever a user's role, name, active flag or password state changes. */
@Component
public class UserDirectory {

    private final UserRepository users;
    private final ConcurrentHashMap<Long, UserPrincipal> cache = new ConcurrentHashMap<>();

    public UserDirectory(UserRepository users) {
        this.users = users;
    }

    /** The active user, or empty when missing or deactivated (those are never cached). */
    public Optional<UserPrincipal> find(long userId) {
        UserPrincipal cached = cache.get(userId);
        if (cached != null) return Optional.of(cached);
        Optional<UserPrincipal> loaded = users.findById(userId).filter(UserRepository.Row::active).map(r -> toPrincipal(r, users.bizIds(r.id())));
        loaded.ifPresent(p -> cache.put(userId, p));
        return loaded;
    }

    public UserPrincipal principal(long userId) {
        return find(userId).orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHENTICATED", "로그인이 필요합니다."));
    }

    public void invalidate(long userId) {
        cache.remove(userId);
    }

    static UserPrincipal toPrincipal(UserRepository.Row r, Set<Long> bizIds) {
        return new UserPrincipal(r.id(), r.login(), r.displayName(), r.role(), bizIds, r.mustChangePassword());
    }
}
