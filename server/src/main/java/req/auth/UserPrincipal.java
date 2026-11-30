package req.auth;

import java.util.Set;
import org.springframework.http.HttpStatus;
import req.common.ApiException;

/**
 * The signed-in user as controllers see it. {@code bizIds} are the 업무 the user works in: those assigned to them and every
 * one under those (UserRepository#heldBizIds), so a check on one 업무 holds for an assignment above it.
 */
public record UserPrincipal(long id, String login, String displayName, Role role, Set<Long> bizIds,
        boolean mustChangePassword) {

    /** 403 unless the role holds the power ({@link Role}'s table). */
    public void require(Capability c) {
        if (!role.can(c)) throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "권한이 없습니다. 관리자에게 부탁하세요.");
    }
}
