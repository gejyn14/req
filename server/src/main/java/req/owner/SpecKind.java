package req.owner;

/**
 * A 명세's 구분, computed and never chosen as such: 신규 when its origin is NEW; otherwise 변경 when a live 요청 refines it or a
 * live RFP 요구사항 holds it, and 현행 (current behaviour kept, nothing asking for a change) when neither does.
 */
public final class SpecKind {

    public static final String NEW = "신규";
    public static final String CHANGED = "변경";
    public static final String CURRENT = "현행";

    private SpecKind() {}

    public static String of(String origin, boolean refined) {
        if ("NEW".equals(origin)) return NEW;
        return refined ? CHANGED : CURRENT;
    }
}
