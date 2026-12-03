package req.template;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import req.meta.ItemType;

/**
 * Turns raw input (typed text, spreadsheet cells, JSON) into the canonical value of a field, or throws
 * {@link FieldValueException}. Canonical values: TEXT and LONG_TEXT, SELECT and DATE (ISO) are Strings;
 * MULTI_SELECT is a List of Strings in choice order; BOOLEAN is a Boolean; USER and ITEM_REF are Long ids;
 * NUMBER is a Long when the value is integral and fits in a long, otherwise a BigDecimal; RICH_TEXT is a
 * {@code {doc, text}} Map ({@link RichText}), from a doc or from plain text. Blank is always null.
 */
public final class FieldCoercer {

    private FieldCoercer() {}

    public static Object coerce(FieldDef def, Object raw, CoercionContext ctx) {
        if (raw == null) return null;
        return switch (def.type()) {
            case TEXT, LONG_TEXT -> text(raw);
            case RICH_TEXT -> RichText.coerce(raw);
            case NUMBER -> number(raw);
            case DATE -> date(raw);
            case BOOLEAN -> bool(raw);
            case SELECT -> select(def, raw);
            case MULTI_SELECT -> multiSelect(def, raw);
            case USER -> user(raw, ctx);
            case ITEM_REF -> itemRef(def, raw, ctx);
        };
    }

    /** The core fields: code, name, biz, system, origin, owner, status. Blank gives null (code must not be blank). */
    public static Object coerceCore(String field, Object raw, CoreContext ctx) {
        String s = raw == null ? null : text(raw);
        return switch (field) {
            case "code" -> code(s);
            case "name" -> s;
            case "biz" -> s == null ? null : lookup(ctx.bizByCodeOrName(s), "UNKNOWN_BIZ", "알 수 없는 업무입니다: " + s);
            case "system" -> s == null ? null : lookup(ctx.systemByName(s), "UNKNOWN_SYSTEM", "알 수 없는 현행 시스템입니다: " + s);
            case "origin" -> origin(s);
            case "owner" -> s == null ? null : owners(s, ctx);
            case "status" -> status(s, ctx.statuses());
            default -> throw new IllegalArgumentException("not a core field: " + field);
        };
    }

    private static String code(String s) {
        if (s == null || s.length() > 100 || s.contains("\n") || s.contains("\t")) {
            throw new FieldValueException("INVALID_CODE", "코드는 1~100자이며 탭과 줄바꿈을 쓸 수 없습니다.");
        }
        return s;
    }

    private static String origin(String s) {
        if (s == null) return null;
        return switch (s.toUpperCase()) {
            // 변경 is how a 현행 item with a BA 요구사항 linked reads (OriginLabel): an exported sheet brings it back.
            case "현행", "변경", "CURRENT" -> "CURRENT";
            case "신규", "NEW" -> "NEW";
            default -> throw new FieldValueException("INVALID_ORIGIN", "넣을 수 없는 구분입니다: " + s + ". 현행, 변경, 신규 가운데 하나를 넣으세요.");
        };
    }

    private static String status(String s, List<String> allowed) {
        if (s == null) return null;
        if (!allowed.isEmpty() && !allowed.contains(s)) {
            throw new FieldValueException("INVALID_STATUS", "사용할 수 없는 상태입니다: " + s);
        }
        return s;
    }

    private static Long lookup(Long id, String code, String message) {
        if (id == null) throw new FieldValueException(code, message);
        return id;
    }

    /** Zero-width characters out, non-breaking spaces to spaces, Excel's _x000D_ out, line ends to \n, trimmed; blank is null. */
    static String text(Object raw) {
        String s = raw instanceof Number n ? plain(n) : raw.toString();
        s = s.replaceAll("[​‌‍﻿]", "").replace(' ', ' ').replace('　', ' ')
                .replace("_x000D_", "").replace("\r\n", "\n").replace('\r', '\n').trim();
        return s.isEmpty() ? null : s;
    }

    private static String plain(Number n) {
        return n instanceof Double || n instanceof Float ? BigDecimal.valueOf(n.doubleValue()).stripTrailingZeros().toPlainString()
                : n.toString();
    }

    private static Object number(Object raw) {
        BigDecimal v;
        if (raw instanceof BigDecimal b) v = b;
        else if (raw instanceof BigInteger b) v = new BigDecimal(b);
        else if (raw instanceof Double || raw instanceof Float) {
            double d = ((Number) raw).doubleValue();
            if (Double.isNaN(d) || Double.isInfinite(d)) throw invalidNumber(raw);
            v = BigDecimal.valueOf(d);
        } else if (raw instanceof Number n) {
            v = BigDecimal.valueOf(n.longValue());
        } else {
            String s = text(raw);
            if (s == null) return null;
            try {
                v = new BigDecimal(s.replace(",", "").replace(" ", ""));
            } catch (NumberFormatException e) {
                throw invalidNumber(raw);
            }
        }
        BigDecimal stripped = v.stripTrailingZeros();
        if (stripped.scale() <= 0 && stripped.precision() - stripped.scale() <= 18) return stripped.longValueExact();
        return v;
    }

    private static FieldValueException invalidNumber(Object raw) {
        return new FieldValueException("INVALID_NUMBER", "숫자가 아닙니다: " + raw);
    }

    private static Object date(Object raw) {
        if (raw instanceof LocalDate d) return d.toString();
        if (raw instanceof LocalDateTime d) return d.toLocalDate().toString();
        if (raw instanceof Number n) return DateParsing.fromNumber(n.doubleValue());
        String s = text(raw);
        return s == null ? null : DateParsing.parse(s);
    }

    private static Object bool(Object raw) {
        if (raw instanceof Boolean b) return b;
        if (raw instanceof Number n) {
            if (n.doubleValue() == 1) return true;
            if (n.doubleValue() == 0) return false;
            throw new FieldValueException("INVALID_BOOLEAN", "예/아니오 값이 아닙니다: " + raw);
        }
        return BooleanMarks.parse(raw.toString());
    }

    private static List<String> choices(FieldDef def) {
        Object c = def.options().get("choices");
        if (!(c instanceof Collection<?> col)) return List.of();
        return col.stream().map(Object::toString).toList();
    }

    private static Object select(FieldDef def, Object raw) {
        String s = text(raw);
        if (s == null) return null;
        if (!choices(def).contains(s)) throw invalidChoice(s);
        return s;
    }

    private static Object multiSelect(FieldDef def, Object raw) {
        List<String> parts = new ArrayList<>();
        if (raw instanceof Collection<?> col) {
            for (Object o : col) {
                String s = o == null ? null : text(o);
                if (s != null) parts.add(s);
            }
        } else {
            String s = text(raw);
            if (s != null) {
                if (choices(def).contains(s)) parts.add(s); // a choice that itself contains a separator, e.g. "A/B"
                else for (String p : s.split("[,;\n/]")) {
                    String t = text(p);
                    if (t != null) parts.add(t);
                }
            }
        }
        if (parts.isEmpty()) return null;
        Set<String> wanted = new LinkedHashSet<>(parts);
        for (String p : wanted) if (!choices(def).contains(p)) throw invalidChoice(p);
        return choices(def).stream().filter(wanted::contains).distinct().toList();
    }

    private static FieldValueException invalidChoice(String s) {
        return new FieldValueException("INVALID_CHOICE", "선택지에 없는 값입니다: " + s);
    }

    private static Object user(Object raw, CoercionContext ctx) {
        String s = text(raw);
        if (s == null) return null;
        return lookup(ctx.userByLoginOrName(s), "UNKNOWN_USER", "알 수 없는 사용자입니다: " + s);
    }

    /** 담당자 named by login or name, split at commas and line breaks: each once, in order; null for none. */
    private static List<Long> owners(String s, CoercionContext ctx) {
        LinkedHashSet<Long> out = new LinkedHashSet<>();
        for (String part : s.split("[,\\n]")) {
            Object id = user(part, ctx);
            if (id != null) out.add((Long) id);
        }
        return out.isEmpty() ? null : List.copyOf(out);
    }

    private static Object itemRef(FieldDef def, Object raw, CoercionContext ctx) {
        String s = text(raw);
        if (s == null) return null;
        ItemType type = ItemType.valueOf(String.valueOf(def.options().get("refType")));
        return lookup(ctx.itemByCode(type, s), "UNKNOWN_ITEM", "알 수 없는 항목입니다: " + s);
    }
}
