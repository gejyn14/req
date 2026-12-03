package req.template;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import req.meta.FieldType;
import req.meta.ItemType;

class FieldCoercerTest {

    private static class Ctx implements CoreContext {
        @Override public Long userByLoginOrName(String t) {
            return switch (t) {
                case "ba1" -> 11L;
                case "홍길동" -> 12L;
                case "김철수" -> throw new FieldValueException("AMBIGUOUS_USER", "동명이인");
                default -> null;
            };
        }
        @Override public Long itemByCode(ItemType type, String code) {
            return type == ItemType.PROGRAM && code.equals("PGM-1") ? 21L : null;
        }
        @Override public Long bizByCodeOrName(String t) { return t.equals("MG") || t.equals("증거금") ? 31L : null; }
        @Override public Long systemByName(String n) { return n.equals("WINGS+") ? 41L : null; }
        @Override public List<String> statuses() { return List.of("작성중", "검토중"); }
    }

    private final Ctx ctx = new Ctx();

    private static FieldDef def(FieldType t, Map<String, Object> options) {
        return new FieldDef("k", "라벨", t, options, false, null);
    }

    private static FieldDef def(FieldType t) {
        return def(t, Map.of());
    }

    private static FieldDef choices(FieldType t, String... c) {
        return def(t, Map.of("choices", List.of(c)));
    }

    private Object co(FieldDef d, Object raw) {
        return FieldCoercer.coerce(d, raw, ctx);
    }

    private String err(FieldDef d, Object raw) {
        return assertThatThrownBy(() -> co(d, raw)).isInstanceOf(FieldValueException.class).actual() instanceof FieldValueException e
                ? e.code() : null;
    }

    @Test
    void number() {
        FieldDef d = def(FieldType.NUMBER);
        assertThat(co(d, "1,234")).isEqualTo(1234L);
        assertThat((BigDecimal) co(d, " 12.50 ")).isEqualByComparingTo("12.50");
        assertThat(co(d, " 12.50 ")).isInstanceOf(BigDecimal.class);
        assertThat(co(d, "")).isNull();
        assertThat(co(d, null)).isNull();
        assertThat(co(d, 46350)).isEqualTo(46350L);
        assertThat(co(d, 46350.0)).isEqualTo(46350L);
        assertThat(co(d, "1 000")).isEqualTo(1000L);
        assertThat(err(d, "abc")).isEqualTo("INVALID_NUMBER");
    }

    @Test
    void date() {
        FieldDef d = def(FieldType.DATE);
        for (String s : List.of("2026-11-24", "2026.11.24", "2026/11/24", "20261124", "2026. 11. 24.", "2026-11-24 00:00:00",
                "2026-11-24T09:30:00", "2026. 11. 24. 오후 3:10"))
            assertThat(co(d, s)).as(s).isEqualTo("2026-11-24");
        assertThat(co(d, "2026. 1. 5.")).isEqualTo("2026-01-05");
        assertThat(co(d, 46350.0)).isEqualTo("2026-11-24");
        assertThat(co(d, 46350)).isEqualTo("2026-11-24");
        assertThat(co(d, 20261124)).isEqualTo("2026-11-24");
        assertThat(co(d, 20261124.0)).isEqualTo("2026-11-24");
        assertThat(err(d, 20261399)).isEqualTo("INVALID_DATE");
        assertThat(co(d, " ")).isNull();
        assertThat(err(d, "2026-13-01")).isEqualTo("INVALID_DATE");
        assertThat(err(d, "어제")).isEqualTo("INVALID_DATE");
    }

    @Test
    void bool() {
        FieldDef d = def(FieldType.BOOLEAN);
        for (String s : List.of("O", "○", "●", "◎", "√", "Y", "예", "1", "true", "✓", "ㅇ", "Ｏ", "있음"))
            assertThat(co(d, s)).as(s).isEqualTo(true);
        for (String s : List.of("X", "-", "0", "N", "아니오", "아니요", "false", "×", "ｘ", "없음", "☐"))
            assertThat(co(d, s)).as(s).isEqualTo(false);
        assertThat(co(d, "")).isNull();
        assertThat(co(d, "  ")).isNull();
        assertThat(co(d, true)).isEqualTo(true);
        assertThat(err(d, "maybe")).isEqualTo("INVALID_BOOLEAN");
    }

    @Test
    void select() {
        FieldDef d = choices(FieldType.SELECT, "조회", "등록");
        assertThat(co(d, " 조회 ")).isEqualTo("조회");
        assertThat(co(d, "")).isNull();
        assertThat(err(d, "검색")).isEqualTo("INVALID_CHOICE");
    }

    @Test
    void multiSelect() {
        FieldDef d = choices(FieldType.MULTI_SELECT, "조회", "등록", "출력");
        assertThat(co(d, "출력, 조회")).isEqualTo(List.of("조회", "출력"));
        assertThat(co(d, "조회;출력")).isEqualTo(List.of("조회", "출력"));
        assertThat(co(d, "조회\n출력")).isEqualTo(List.of("조회", "출력"));
        assertThat(co(d, "조회/등록")).isEqualTo(List.of("조회", "등록"));
        assertThat(co(d, "조회,조회")).isEqualTo(List.of("조회"));
        assertThat(co(d, List.of("출력", "조회"))).isEqualTo(List.of("조회", "출력"));
        assertThat(co(d, " , ")).isNull();
        assertThat(err(d, "조회,검색")).isEqualTo("INVALID_CHOICE");
    }

    @Test
    void text() {
        assertThat(co(def(FieldType.LONG_TEXT), "a\r\nb")).isEqualTo("a\nb");
        assertThat(co(def(FieldType.LONG_TEXT), "a_x000D_\nb")).isEqualTo("a\nb");
        assertThat(co(def(FieldType.TEXT), "​가 나")).isEqualTo("가 나");
        assertThat(co(def(FieldType.TEXT), "  ")).isNull();
    }

    @Test
    void user() {
        FieldDef d = def(FieldType.USER);
        assertThat(co(d, "ba1")).isEqualTo(11L);
        assertThat(co(d, "홍길동")).isEqualTo(12L);
        assertThat(err(d, "김철수")).isEqualTo("AMBIGUOUS_USER");
        assertThat(err(d, "nobody")).isEqualTo("UNKNOWN_USER");
    }

    @Test
    void itemRef() {
        FieldDef d = def(FieldType.ITEM_REF, Map.of("refType", "PROGRAM"));
        assertThat(co(d, "PGM-1")).isEqualTo(21L);
        assertThat(err(d, "NOPE")).isEqualTo("UNKNOWN_ITEM");
    }

    @Test
    void core() {
        assertThat(FieldCoercer.coerceCore("status", "검토중", ctx)).isEqualTo("검토중");
        assertThatThrownBy(() -> FieldCoercer.coerceCore("status", "완료", ctx))
                .isInstanceOfSatisfying(FieldValueException.class, e -> assertThat(e.code()).isEqualTo("INVALID_STATUS"));
        assertThat(FieldCoercer.coerceCore("biz", " 증거금 ", ctx)).isEqualTo(31L);
        assertThat(FieldCoercer.coerceCore("biz", "MG", ctx)).isEqualTo(31L);
        assertThat(FieldCoercer.coerceCore("biz", "", ctx)).isNull();
        assertThat(FieldCoercer.coerceCore("system", "WINGS+", ctx)).isEqualTo(41L);
        assertThat(FieldCoercer.coerceCore("origin", "현행", ctx)).isEqualTo("CURRENT");
        assertThat(FieldCoercer.coerceCore("origin", "new", ctx)).isEqualTo("NEW");
        assertThat(FieldCoercer.coerceCore("owner", "ba1", ctx)).isEqualTo(List.of(11L));
        assertThat(FieldCoercer.coerceCore("owner", "ba1, 홍길동\nba1", ctx)).as("every 담당자 once, in order").isEqualTo(List.of(11L, 12L));
        assertThat(FieldCoercer.coerceCore("code", "  SCR-1 ", ctx)).isEqualTo("SCR-1");
        for (String[] bad : new String[][] {{"biz", "없음X"}, {"system", "x"}, {"origin", "중고"}, {"owner", "nobody"},
                {"code", ""}, {"code", "a\tb"}, {"code", "a".repeat(101)}}) {
            assertThatThrownBy(() -> FieldCoercer.coerceCore(bad[0], bad[1], ctx)).as(bad[0] + "=" + bad[1])
                    .isInstanceOf(FieldValueException.class);
        }
    }
}
