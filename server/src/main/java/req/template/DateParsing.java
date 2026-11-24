package req.template;

import java.time.DateTimeException;
import java.time.LocalDate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Dates as people type them or Excel shows them, normalized to ISO yyyy-MM-dd. */
final class DateParsing {

    /** yyyy-MM-dd, yyyy.MM.dd, yyyy/MM/dd, "yyyy. M. d." with an optional time part that is dropped. */
    private static final Pattern SEPARATED = Pattern.compile(
            "(\\d{4})\\s*[-./]\\s*(\\d{1,2})\\s*[-./]\\s*(\\d{1,2})\\.?(?:[T\\s]+(?:오전|오후|AM|PM|am|pm)?\\s*\\d{1,2}:\\d{2}.*)?");
    private static final Pattern COMPACT = Pattern.compile("(\\d{4})(\\d{2})(\\d{2})");
    private static final LocalDate EXCEL_EPOCH = LocalDate.of(1899, 12, 30);
    private static final long EXCEL_MAX = 2_958_465; // 9999-12-31

    private DateParsing() {}

    static String parse(String cleaned) {
        Matcher m = SEPARATED.matcher(cleaned);
        if (!m.matches()) m = COMPACT.matcher(cleaned);
        if (!m.matches()) throw invalid(cleaned);
        try {
            return LocalDate.of(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3))).toString();
        } catch (DateTimeException e) {
            throw invalid(cleaned);
        }
    }

    /** An integral number in 10000101..99991231 that is a valid yyyyMMdd is a compact date; otherwise an Excel serial. */
    static String fromNumber(double n) {
        if (n == Math.rint(n) && n >= 10000101 && n <= 99991231) {
            try {
                return parse(String.valueOf((long) n));
            } catch (FieldValueException e) {
                // not a real date: falls through to the serial path, which rejects it as out of range
            }
        }
        return fromExcelSerial(n);
    }

    /** An Excel serial day number (the fraction, if any, is the time of day and is dropped). */
    static String fromExcelSerial(double serial) {
        long days = (long) Math.floor(serial);
        if (Double.isNaN(serial) || days < 1 || days > EXCEL_MAX) throw invalid(String.valueOf(serial));
        return EXCEL_EPOCH.plusDays(days).toString();
    }

    private static FieldValueException invalid(String text) {
        return new FieldValueException("INVALID_DATE", "날짜 형식이 올바르지 않습니다: " + text);
    }
}
