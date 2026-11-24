package req.template;

import java.util.Set;

/** The WINGS check-mark vocabulary: what counts as on, off, or blank in a spreadsheet cell. */
final class BooleanMarks {

    private static final Set<String> ON = Set.of("o", "y", "yes", "ok", "v", "true", "1", "예", "유", "있음", "해당");
    private static final Set<String> OFF = Set.of("", "x", "×", "✕", "✗", "ｘ", "n", "no", "0", "false", "-", "–", "—",
            "무", "없음", "해당없음", "미해당", "☐", "아니오", "아니요");

    private BooleanMarks() {}

    /** True or false for a mark, null for blank; any other single character is on. Anything else is INVALID_BOOLEAN. */
    static Boolean parse(String raw) {
        String s = raw.replaceAll("[​‌﻿ 　]", "").trim().toLowerCase();
        if (s.isEmpty()) return null;
        if (ON.contains(s)) return true;
        if (OFF.contains(s)) return false;
        if (s.codePointCount(0, s.length()) == 1) return true;
        throw new FieldValueException("INVALID_BOOLEAN", "예/아니오 값이 아닙니다: " + raw.trim());
    }
}
