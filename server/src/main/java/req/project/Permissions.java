package req.project;

import java.util.Collection;
import java.util.EnumSet;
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

    /** Why a cell, a file or a delete of a 요청 or 명세 is refused to one who neither wrote it nor is its 담당자. */
    public static final String AS_WRITTEN = "요청과 명세의 글은 쓴 사람과 담당자만 고칩니다. 업무, 현행 시스템, 상태, 담당자는 바꿀 수 있습니다.";

    /** The types whose text only their writer and their 담당자 change (2026-12-03): 요청 and 명세. Others comment. */
    private static final Set<ItemType> OWNED_TEXT = EnumSet.of(ItemType.BIZ_REQ, ItemType.BA_REQ);

    /**
     * What a 현업 writes in the 업무 they are assigned to (2026-12-03): what they upload may become a 요청 or a 명세, so they
     * write 명세, 화면 and 업무 규칙 too, but no 개발 산출물. Their own 요청 they write in any 업무.
     */
    private static final Set<ItemType> BUSINESS_WRITES = EnumSet.of(ItemType.BIZ_REQ, ItemType.BA_REQ, ItemType.SCREEN, ItemType.SCREEN_IO,
            ItemType.RULE);

    public boolean canEdit(UserPrincipal u, ItemType type, Long bizId, long createdBy) {
        if (!u.role().writes()) return false;
        return switch (u.role()) {
            case ADMIN -> true;
            case BUSINESS -> type == ItemType.BIZ_REQ && createdBy == u.id() || BUSINESS_WRITES.contains(type) && assigned(u, bizId);
            default -> byBiz(u, type, bizId);
        };
    }

    /** 확인 of an item's 영향확인 flags (P4): one of its 담당자, anyone who may edit it, or ADMIN. */
    public boolean canClearImpact(UserPrincipal u, ItemType type, Long bizId, long createdBy, Collection<Long> owners) {
        return owners.contains(u.id()) || canEdit(u, type, bizId, createdBy);
    }

    /**
     * One cell of the item. The triage cells ({@link #TRIAGE}) need the right to edit the item; every other cell is what
     * the item says, and needs {@link #canRewrite}.
     */
    public boolean canEditCell(UserPrincipal u, ItemType type, Long bizId, long createdBy, Collection<Long> owners, String field) {
        return TRIAGE.contains(field) ? canEdit(u, type, bizId, createdBy) : canRewrite(u, type, bizId, createdBy, owners);
    }

    /**
     * What the item says: its text cells, its files, the item itself (delete). A 요청 or 명세 only its writer and its 담당자
     * change (2026-12-03, in place of spec §6.3's rule for a 현업's 요청); anyone who may edit it triages it and comments.
     */
    public boolean canRewrite(UserPrincipal u, ItemType type, Long bizId, long createdBy, Collection<Long> owners) {
        if (u.role() == Role.ADMIN) return true;
        if (!OWNED_TEXT.contains(type)) return canEdit(u, type, bizId, createdBy);
        return writes(u, type) && (createdBy == u.id() || owners.contains(u.id()));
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
        if (u.role() == Role.BUSINESS && type == ItemType.BIZ_REQ) return true;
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

    /** A 기획서 (PPT) or its next version in a 업무: ADMIN, or a BA or 현업 assigned to that 업무. */
    public boolean canUploadDeck(UserPrincipal u, long bizId) {
        return u.role() == Role.ADMIN || (u.role() == Role.BA || u.role() == Role.BUSINESS) && u.bizIds().contains(bizId);
    }

    public void requireBizManager(UserPrincipal u, long bizId) {
        if (!canManageBiz(u, bizId)) throw forbidden();
    }

    public static ApiException forbidden() {
        return new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "권한이 없습니다.");
    }

    /** Whether the role writes items of the type at all. */
    private static boolean writes(UserPrincipal u, ItemType type) {
        if (!u.role().writes()) return false;
        return switch (u.role()) {
            case BUSINESS -> BUSINESS_WRITES.contains(type);
            case DEV -> type != ItemType.GOAL && type != ItemType.BIZ_REQ && type != ItemType.BA_REQ;
            default -> true;
        };
    }

    private static boolean assigned(UserPrincipal u, Long bizId) {
        return bizId != null && u.bizIds().contains(bizId);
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
