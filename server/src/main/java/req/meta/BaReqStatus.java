package req.meta;

import java.util.List;

/** BA 요구사항 (P3). The first is where a new one starts. */
public enum BaReqStatus implements WorkflowStatus {
    DRAFT("작성중"), REQUESTED("확인요청"), CONFIRMED("확인완료"), REVISION("보완요청");

    private final String label;

    BaReqStatus(String label) {
        this.label = label;
    }

    @Override
    public String label() {
        return label;
    }

    @Override
    public ItemType type() {
        return ItemType.BA_REQ;
    }

    public static List<String> labels() {
        return WorkflowStatus.labels(values());
    }
}
