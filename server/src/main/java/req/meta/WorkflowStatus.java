package req.meta;

import java.util.Arrays;
import java.util.List;

/**
 * A status of one of the two types with a workflow (P1). The stored status is its label; the label lists are fixed here,
 * and no admin edits them.
 */
public sealed interface WorkflowStatus permits BizReqStatus, BaReqStatus {

    String label();

    ItemType type();

    /** The status a stored label names for an item of the type; a label from before Phase 2 acts as the type's 작성중. */
    static WorkflowStatus of(ItemType type, String label) {
        WorkflowStatus[] all = switch (type) {
            case BIZ_REQ -> BizReqStatus.values();
            case BA_REQ -> BaReqStatus.values();
            default -> throw new IllegalArgumentException(type + " has no workflow");
        };
        return Arrays.stream(all).filter(s -> s.label().equals(label)).findFirst().orElse(all[0]);
    }

    static List<String> labels(WorkflowStatus[] all) {
        return Arrays.stream(all).map(WorkflowStatus::label).toList();
    }
}
