package req.owner;

import java.util.List;
import req.meta.ItemType;

/**
 * A 화면 or 업무 규칙 as the place its requirements are written: the item, its 화면 IO 항목 (components) with how many 명세
 * are pinned to each, the 명세 written under it by number, the other 명세 and IT 요건 that link to it or its components
 * (owned elsewhere or by none), the 요청 written under it, and a 화면's 프로세스 and 프로그램 (its USES links).
 */
public record OwnerPage(Owner owner, List<Part> parts, List<Spec> specs, List<Spec> others, List<Request> requests, List<Use> uses) {

    /** {@code ownerId}/{@code ownerName}: the person who looks after it (담당자). */
    public record Owner(long id, ItemType type, String code, String name, Long bizId, Long ownerId, String ownerName, String status) {}

    /** A 화면 IO 항목 and the live 명세 of this 화면 pinned to it. */
    public record Part(long id, String code, String name, long specs) {}

    /**
     * A 명세 (or, among {@code others}, an IT 요건): its alias when numbered, its 화면 요소, its own 소속 (null: its 업무), and
     * its 구분 ({@link SpecKind}; null for an IT 요건) and its 업무.
     */
    public record Spec(long id, ItemType type, String code, String alias, String name, String status, Long partId, Long ownerItemId,
            ItemType ownerType, String ownerCode, String ownerName, String origin, String kind, Long bizId) {}

    public record Request(long id, String code, String name, String status, Long partId) {}

    /** A 프로세스 or 프로그램 the 화면 uses, by the link's id (to take it off). */
    public record Use(long linkId, long id, ItemType type, String code, String name, String status) {}
}
