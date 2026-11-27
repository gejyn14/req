package req.status;

import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import org.springframework.http.HttpStatus;
import req.common.ApiException;

/**
 * The point the 현황 is set beside (비교 기준), as {@code ?compare=} names it: {@code week} (지난주, the night's record of
 * seven days ago), a day {@code 2026-11-20} (that day's night), or {@code baseline-12} (the record that 기준선 took).
 */
public sealed interface ComparePoint {

    /** One Seoul day's night; {@code lastWeek} when asked as 지난주. */
    record Day(LocalDate day, boolean lastWeek) implements ComparePoint {}

    record Baseline(long id) implements ComparePoint {}

    /** Null for none; 400 for anything else, or for a day after today. */
    static ComparePoint parse(String compare, LocalDate today) {
        if (compare == null || compare.isBlank()) return null;
        if (compare.equals("week")) return new Day(today.minusDays(7), true);
        if (compare.startsWith("baseline-")) {
            try {
                return new Baseline(Long.parseLong(compare.substring("baseline-".length())));
            } catch (NumberFormatException e) {
                throw invalid();
            }
        }
        LocalDate day;
        try {
            day = LocalDate.parse(compare);
        } catch (DateTimeParseException e) {
            throw invalid();
        }
        if (day.isAfter(today)) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_FILTER", "오늘 이후의 날짜와는 비교할 수 없습니다.");
        return new Day(day, false);
    }

    private static ApiException invalid() {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_FILTER", "비교 기준은 week, 날짜(yyyy-MM-dd) 또는 baseline-번호입니다.");
    }
}
