package req.flow;

import req.meta.ItemType;

/** What a person does to move a requirement along (P2, P3). Its rule is {@link Flow#RULES}. */
public enum Action {
    SUBMIT(ItemType.BIZ_REQ, "제출", false),
    WITHDRAW(ItemType.BIZ_REQ, "회수", false),
    START_ANALYSIS(ItemType.BIZ_REQ, "분석 시작", false),
    REJECT(ItemType.BIZ_REQ, "반려", true),
    RESUBMIT(ItemType.BIZ_REQ, "재제출", false),
    REQUEST_CONFIRM(ItemType.BA_REQ, "확인요청", false),
    CANCEL_REQUEST(ItemType.BA_REQ, "요청 취소", false),
    CONFIRM(ItemType.BA_REQ, "확인", false),
    ASK_REVISION(ItemType.BA_REQ, "보완요청", true),
    UNCONFIRM(ItemType.BA_REQ, "확인 취소", false);

    private final ItemType type;
    private final String label;
    private final boolean needsText;

    Action(ItemType type, String label, boolean needsText) {
        this.type = type;
        this.label = label;
        this.needsText = needsText;
    }

    public ItemType type() {
        return type;
    }

    public String label() {
        return label;
    }

    /** A reason (반려) or a comment (보완요청) is required; it is posted as a row comment by the actor. */
    public boolean needsText() {
        return needsText;
    }

    /** The row comment that carries the text: "반려: …", "보완요청: …". */
    public String comment(String text) {
        return label + ": " + text;
    }
}
