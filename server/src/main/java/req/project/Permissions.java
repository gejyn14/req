package req.project;

import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.meta.ItemType;

/**
 * Who may edit, create and comment, by role and assigned 업무. {@link #canEdit} is the item as a whole: links, comment
 * resolve, moves and restores, and its triage cells. {@link #canEditCell} and {@link #canRewrite} narrow it for what the item
 * says.
 */
@Component
public class Permissions {

    /** The cells of an item that place and track it rather than say what it is: 업무, 현행 시스템, 상태, 담당자, 소속. */
    public static final Set<String> TRIAGE = Set.of("biz", "system", "status", "owner", "ownerItem", "ownerPart");

    /** Why a cell, a file or a delete of a 현업 요구사항 someone else wrote is refused to a BA. */
    public static final String AS_WRITTEN = "다른 사람이 쓴 현업 요구사항은 업무, 현행 시스템, 상태, 담당자만 바꿀 수 있습니다.";

    public boolean canEdit(UserPrincipal u, ItemType type, Long bizId, long createdBy) {
        if (!u.role().writes()) return false;
        return switch (u.role()) {
            case ADMIN -> true;
            case BUSINESS -> type == ItemType.BIZ_REQ && createdBy == u.id();
            default -> byBiz(u, type, bizId);
        };
    }

    /** 확인 of an item's 영향확인 flags (P4): its owner, anyone who may edit it, or ADMIN. */
    public boolean canClearImpact(UserPrincipal u, ItemType type, Long bizId, long createdBy, Long ownerId) {
        return ownerId != null && ownerId == u.id() || canEdit(u, type, bizId, createdBy);
    }

    /**
     * One cell of the item. The triage cells ({@link #TRIAGE}) need the right to edit the item; every other cell is what
     * the item says, and needs {@link #canRewrite}.
     */
    public boolean canEditCell(UserPrincipal u, ItemType type, Long bizId, long createdBy, String field) {
        return TRIAGE.contains(field) ? canEdit(u, type, bizId, createdBy) : canRewrite(u, type, bizId, createdBy);
    }

    /**
     * What the item says: its text cells, its files, the item itself (delete). Spec §6.3: what a 현업 wrote is kept exactly
     * as written, so a BA who may edit a 현업 요구사항 someone else wrote triages it and no more.
     */
    public boolean canRewrite(UserPrincipal u, ItemType type, Long bizId, long createdBy) {
        if (u.role() == Role.BA && type == ItemType.BIZ_REQ && createdBy != u.id()) return false;
        return canEdit(u, type, bizId, createdBy);
    }

    /** Why a status move into or out of a sign-off status ({@link ItemType#signOff()}) is refused. */
    public static final String SIGN_OFF = "확정은 그 업무의 BA나 관리자가 정합니다.";

    /** Why a cell, a file, a move or a delete of an item at its sign-off status is refused. */
    public static final String SIGNED_OFF = "확정된 IT 요건은 그 업무의 BA나 관리자만 고칩니다.";

    /**
     * A move of the item's status from {@code from} to {@code to}, on top of the right to edit it: into or out of its
     * type's sign-off status only by ADMIN or a BA of its 업무. A ruling of I1 (2026-11-27) the user may change.
     */
    public boolean canMoveStatus(UserPrincipal u, ItemType type, Long bizId, String from, String to) {
        String signOff = type.signOff();
        if (signOff == null || !signOff.equals(from) && !signOff.equals(to)) return true;
        return signsOff(u, bizId);
    }

    /**
     * Anything but the status of an item at its type's sign-off status (a 확정 IT 요건), on top of the right to edit it:
     * only ADMIN or a BA of its 업무. A ruling of L1 (2026-11-28) the user may change.
     */
    public boolean canChangeSignedOff(UserPrincipal u, ItemType type, Long bizId, String status) {
        return type.signOff() == null || !type.signOff().equals(status) || signsOff(u, bizId);
    }

    private boolean signsOff(UserPrincipal u, Long bizId) {
        return u.role() == Role.ADMIN || bizId != null && canManageBiz(u, bizId);
    }

    public boolean canCreate(UserPrincipal u, ItemType type, Long bizId) {
        if (u.role() == Role.BUSINESS) return type == ItemType.BIZ_REQ;
        return canEdit(u, type, bizId, -1);
    }

    public boolean canComment(UserPrincipal u) {
        return true;
    }

    /** What belongs to one 업무 (its added columns, its shared views): ADMIN, or a BA assigned to that 업무. */
    public boolean canManageBiz(UserPrincipal u, long bizId) {
        return u.role() == Role.ADMIN || (u.role() == Role.BA && u.bizIds().contains(bizId));
    }

    /**
     * 해당 없음 of an item and its undo, by the item's 업무 (a child's, its parent's): ADMIN, or a BA assigned to it. A ruling
     * of K1 (2026-11-27) the user may change.
     */
    public boolean canSetAside(UserPrincipal u, Long bizId) {
        return u.role() == Role.ADMIN || bizId != null && canManageBiz(u, bizId);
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
