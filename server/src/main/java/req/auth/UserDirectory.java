package req.auth;

import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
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
        Optional<UserPrincipal> loaded = users.findById(userId).filter(UserRepository.Row::active).map(r -> toPrincipal(r, users.heldBizIds(r.id())));
        loaded.ifPresent(p -> cache.put(userId, p));
        return loaded;
    }

    public UserPrincipal principal(long userId) {
        return find(userId).orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHENTICATED", "로그인이 필요합니다."));
    }

    /** Drops the cached user; inside a transaction this waits for the commit so no reader re-caches old data. */
    public void invalidate(long userId) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    cache.remove(userId);
                }
            });
        } else {
            cache.remove(userId);
        }
    }

    /** Drops every cached user, as {@link #invalidate} does one: the 업무 tree changed, and with it who holds which 업무. */
    public void invalidateAll() {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    cache.clear();
                }
            });
        } else {
            cache.clear();
        }
    }

    static UserPrincipal toPrincipal(UserRepository.Row r, Set<Long> bizIds) {
        return new UserPrincipal(r.id(), r.login(), r.displayName(), r.role(), bizIds, r.mustChangePassword());
    }
}
