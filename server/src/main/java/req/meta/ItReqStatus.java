package req.meta;

import java.util.Arrays;
import java.util.List;

/**
 * IT 요건 (I1): plain status moves, as a 산출물's, and no workflow. The labels are fixed here, because only a BA of the
 * item's 업무 or ADMIN moves one into or out of {@link #CONFIRMED} ({@link ItemType#signOff()}). The first is where a new
 * one starts.
 */
public enum ItReqStatus {
    DRAFT("작성중"), REVIEW("검토중"), CONFIRMED("확정");

    private final String label;

    ItReqStatus(String label) {
        this.label = label;
    }

    public String label() {
        return label;
    }

    public static List<String> labels() {
        return Arrays.stream(values()).map(ItReqStatus::label).toList();
    }
}
