package req.excel;

import java.math.BigDecimal;
import java.math.MathContext;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.regex.Pattern;

/**
 * What the import makes of a spreadsheet cell. Text loses what Excel and copy-paste leave in it; numbers, booleans and
 * dates stay values, and read as Excel shows them where text is wanted.
 */
public final class CellText {

    private static final Pattern ZERO_WIDTH = Pattern.compile("[​‌﻿]");
    private static final Pattern SPACES = Pattern.compile("\\s+");
    /** Excel keeps 15 significant digits: 0.1 + 0.2 shows as 0.3. */
    private static final MathContext EXCEL_DIGITS = new MathContext(15);
    private static final DateTimeFormatter MINUTES = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");

    private CellText() {}

    /**
     * A String loses Excel's {@code _x000D_}, gets {@code \n} line ends, loses zero-width characters, gets plain spaces
     * for no-break and ideographic ones and is trimmed; blank is null. Anything else (numbers above all) is returned as is.
     */
    public static Object clean(Object raw) {
        if (!(raw instanceof String s)) return raw;
        String t = ZERO_WIDTH.matcher(s.replace("_x000D_", "").replace("\r\n", "\n").replace('\r', '\n')).replaceAll("")
                .replace(' ', ' ').replace('　', ' ').strip();
        return t.isEmpty() ? null : t;
    }

    /**
     * A cleaned cell as text: a number as its plain decimal at Excel's precision (no ".0", no exponent), a date as
     * yyyy-MM-dd (with HH:mm when it has a time), a boolean as TRUE or FALSE; null stays null.
     */
    static String text(Object v) {
        return switch (v) {
            case null -> null;
            case String s -> s;
            case BigDecimal d -> plain(d);
            case Double d -> plain(BigDecimal.valueOf(d));
            case Float f -> plain(BigDecimal.valueOf(f.doubleValue()));
            case Number n -> n.toString();
            case LocalDateTime t -> t.toLocalTime().equals(java.time.LocalTime.MIDNIGHT) ? t.toLocalDate().toString() : t.format(MINUTES);
            case LocalDate d -> d.toString();
            case Boolean b -> b ? "TRUE" : "FALSE";
            default -> v.toString();
        };
    }

    /** A number at Excel's precision, as text without exponent or trailing zeros. */
    static String plain(BigDecimal d) {
        BigDecimal r = d.round(EXCEL_DIGITS).stripTrailingZeros();
        return r.signum() == 0 ? "0" : r.toPlainString();
    }

    /** What header text is matched by: no whitespace at all (full-width spaces too), lower case. */
    static String headerKey(String s) {
        Object c = clean(s);
        return c == null ? "" : SPACES.matcher((String) c).replaceAll("").toLowerCase(java.util.Locale.ROOT);
    }

    /** One header cell in a saved header signature: trimmed, inner whitespace collapsed to one space; blank is "". */
    static String signaturePart(String s) {
        Object c = clean(s);
        return c == null ? "" : SPACES.matcher((String) c).replaceAll(" ");
    }
}
