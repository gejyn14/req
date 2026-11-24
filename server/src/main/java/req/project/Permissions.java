package req.project;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.meta.ItemType;

/** Who may edit, create and comment, by role and assigned 업무. */
@Component
public class Permissions {

    public boolean canEdit(UserPrincipal u, ItemType type, Long bizId, long createdBy) {
        return switch (u.role()) {
            case ADMIN -> true;
            case VIEWER -> false;
            case BUSINESS -> type == ItemType.BIZ_REQ && createdBy == u.id();
            default -> byBiz(u, type, bizId);
        };
    }

    public boolean canCreate(UserPrincipal u, ItemType type, Long bizId) {
        if (u.role() == Role.BUSINESS) return type == ItemType.BIZ_REQ;
        return canEdit(u, type, bizId, -1);
    }

    public boolean canComment(UserPrincipal u) {
        return true;
    }

    public void requireAdmin(UserPrincipal u) {
        if (u.role() != Role.ADMIN) throw forbidden();
    }

    /** What belongs to one 업무 (its added columns, its shared views): ADMIN, or a BA assigned to that 업무. */
    public boolean canManageBiz(UserPrincipal u, long bizId) {
        return u.role() == Role.ADMIN || (u.role() == Role.BA && u.bizIds().contains(bizId));
    }

    public void requireBizManager(UserPrincipal u, long bizId) {
        if (!canManageBiz(u, bizId)) throw forbidden();
    }

    public static ApiException forbidden() {
        return new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "권한이 없습니다.");
    }

    private static boolean byBiz(UserPrincipal u, ItemType type, Long bizId) {
        if (u.role() == Role.BA) {
            if (type == ItemType.GOAL) return true;
        } else if (type == ItemType.GOAL || type == ItemType.BIZ_REQ || type == ItemType.BA_REQ) {
            return false; // DEV
        }
        return bizId != null && u.bizIds().contains(bizId);
    }
}
