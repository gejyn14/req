package req.status;

import java.util.Map;
import req.meta.BaReqStatus;
import req.meta.BizReqStatus;
import req.meta.ItemType;

/** What the 주간 보고 counts, in its column order, each with its label. */
public enum Kind {
    CREATED_BIZ("새 현업 요구사항"),
    CREATED_BA("새 BA 요구사항"),
    SUBMITTED("제출"),
    REJECTED("반려"),
    CONFIRMED("확인완료"),
    REVISION("보완요청"),
    LINKED("연결 추가"),
    IMPACT_RAISED("영향확인 발생"),
    IMPACT_CLEARED("영향확인 처리");

    private static final Map<ItemType, Kind> CREATED = Map.of(ItemType.BIZ_REQ, CREATED_BIZ, ItemType.BA_REQ, CREATED_BA);

    /** The status a requirement moves to, by type, that the report counts. */
    private static final Map<ItemType, Map<String, Kind>> MOVED_TO = Map.of(
            ItemType.BIZ_REQ, Map.of(BizReqStatus.SUBMITTED.label(), SUBMITTED, BizReqStatus.REJECTED.label(), REJECTED),
            ItemType.BA_REQ, Map.of(BaReqStatus.CONFIRMED.label(), CONFIRMED, BaReqStatus.REVISION.label(), REVISION));

    private final String label;

    Kind(String label) {
        this.label = label;
    }

    public String label() {
        return label;
    }

    /**
     * What a history row counts as, or null. {@code status}: the label a status row set; {@code linked}: a link row that
     * added the link. 영향확인 발생 is not in item_history ({@code impact_raise}).
     */
    static Kind of(String op, String field, ItemType type, String status, boolean linked) {
        if ("CREATE".equals(op)) return CREATED.get(type);
        if ("EVENT".equals(op)) return "impact".equals(field) ? IMPACT_CLEARED : null;
        if ("status".equals(field)) return status == null ? null : MOVED_TO.getOrDefault(type, Map.of()).get(status);
        return linked ? LINKED : null;
    }
}
