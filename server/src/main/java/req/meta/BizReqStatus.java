package req.meta;

import java.util.List;

/** 현업 요구사항 (P2). The first is where a new one starts. */
public enum BizReqStatus implements WorkflowStatus {
    DRAFT("작성중"), SUBMITTED("제출"), ANALYZING("분석중"), REFLECTED("반영완료"), REJECTED("반려");

    private final String label;

    BizReqStatus(String label) {
        this.label = label;
    }

    @Override
    public String label() {
        return label;
    }

    @Override
    public ItemType type() {
        return ItemType.BIZ_REQ;
    }

    public static List<String> labels() {
        return WorkflowStatus.labels(values());
    }
}
