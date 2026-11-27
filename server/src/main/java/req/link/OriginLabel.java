package req.link;

import req.meta.ItemType;

/** The 구분 column: 신규, 변경 or 현행 for deliverables; blank for requirements. */
public final class OriginLabel {

    private OriginLabel() {}

    /** {@code incomingReqItemLinks} counts the REQ_ITEM links into the item whose requirement end is live. */
    public static String of(ItemType type, String origin, int incomingReqItemLinks) {
        if (type.kind() == ItemType.Kind.REQUIREMENT) return "";
        if ("NEW".equals(origin)) return "신규";
        return incomingReqItemLinks > 0 ? "변경" : "현행";
    }
}
