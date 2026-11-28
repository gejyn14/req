package req.status;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import req.meta.ItemType;
import req.template.TemplateService.BizFields;
import req.template.TemplateService.RequiredRule;

/**
 * How the 현황's numbers are counted, in the sentences printed under its tables and in its workbooks. The page prints
 * them as {@link StatusView#sentences()} sends them; it has no copy of its own.
 */
public final class StatusRules {

    public static final String CONFIRM = "확인율 = 확인완료 ÷ (확인요청 + 확인완료 + 보완요청). 작성중은 빼고 셉니다.";
    public static final String DONE = "완료율 = (전체 − 미완료) ÷ 전체.";
    public static final String ORIGIN = "구분: 신규는 새로 만드는 것, 변경은 BA 요구사항이나 IT 요건과 이어진 현행 항목, 현행은 이어지지 않은 현행 항목입니다.";
    public static final String NOT_APPLICABLE = "해당 없음: 사유와 함께 정해 누락에서 뺀 항목입니다. 요구사항이 필요 없는 신규 항목과 산출물이 필요 없는 IT 요건입니다. 합계에 넣지 않고 따로 셉니다.";
    public static final String REVIEW = "검토율 = 검토 완료 ÷ 현행 분석이 쓴 항목. 하위 항목(화면 IO 등)은 빼고 셉니다.";

    private StatusRules() {}

    /** What 문서화 미완료 counts for one type. */
    public static String required(RequiredRule rule) {
        List<String> fields = rule == null ? List.of() : rule.fields();
        boolean document = rule != null && rule.document();
        if (document && !fields.isEmpty()) return "필수 칸(" + String.join(", ", fields) + ") 중 하나가 비었거나 문서가 빈 항목이 미완료입니다.";
        if (document) return "문서가 빈 항목이 미완료입니다.";
        if (!fields.isEmpty()) return "필수 칸(" + String.join(", ", fields) + ") 중 하나라도 빈 항목이 미완료입니다.";
        return "필수 칸이 없어 모두 완료로 셉니다.";
    }

    /** What one 업무's template does to the rule: the required fields it does not use, and those it adds. */
    public static String biz(String name, BizFields b) {
        List<String> parts = new ArrayList<>();
        if (!b.hidden().isEmpty()) parts.add(String.join(", ", b.hidden()) + " 칸을 쓰지 않아 세지 않습니다");
        if (!b.added().isEmpty()) parts.add(String.join(", ", b.added()) + " 칸도 채워야 합니다");
        return name + "에서는 " + String.join(". ", parts) + ".";
    }

    /** Every sentence the page prints, for the rules of these types and the 업무 shown ({@code names}: id to name). */
    public static StatusView.Sentences sentences(List<RequiredRule> rules, Map<Long, String> names) {
        Map<ItemType, String> required = new EnumMap<>(ItemType.class);
        Map<ItemType, Map<Long, String>> biz = new EnumMap<>(ItemType.class);
        for (RequiredRule r : rules) {
            required.put(r.type(), required(r));
            Map<Long, String> own = new LinkedHashMap<>();
            for (BizFields b : r.biz()) {
                if (names.containsKey(b.bizId()) && !(b.hidden().isEmpty() && b.added().isEmpty())) own.put(b.bizId(), biz(names.get(b.bizId()), b));
            }
            if (!own.isEmpty()) biz.put(r.type(), own);
        }
        return new StatusView.Sentences(CONFIRM, DONE, ORIGIN, NOT_APPLICABLE, REVIEW, required, biz);
    }
}
