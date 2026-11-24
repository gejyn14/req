package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import org.junit.jupiter.api.Test;

class CellTextTest {

    @Test
    void removesExcelCarriageReturnEscapesAndNormalizesLineEnds() {
        assertThat(CellText.clean("첫 줄_x000D_\n둘째 줄")).isEqualTo("첫 줄\n둘째 줄");
        assertThat(CellText.clean("a\r\nb\rc")).isEqualTo("a\nb\nc");
        assertThat(CellText.clean("_x000D_")).isNull();
    }

    @Test
    void ideographicAndNoBreakSpacesBecomeSpacesAndZeroWidthGoes() {
        assertThat(CellText.clean("화면　설명")).isEqualTo("화면 설명");
        assertThat(CellText.clean(" 전표 입력 ")).isEqualTo("전표 입력");
        assertThat(CellText.clean("​AC‌0110﻿")).isEqualTo("AC0110");
        assertThat(CellText.clean("　 　")).isNull();
    }

    @Test
    void numbersAndOtherValuesPassThroughUntouched() {
        BigDecimal n = new BigDecimal("46350.0");
        assertThat(CellText.clean(n)).isSameAs(n);
        assertThat(CellText.clean(12)).isEqualTo(12);
        assertThat(CellText.clean(Boolean.TRUE)).isEqualTo(Boolean.TRUE);
        assertThat(CellText.clean(LocalDate.of(2026, 11, 24))).isEqualTo(LocalDate.of(2026, 11, 24));
        assertThat(CellText.clean(null)).isNull();
    }

    @Test
    void textOfANumberIsItsPlainDecimalAsExcelShowsIt() {
        assertThat(CellText.text(new BigDecimal("101.0"))).isEqualTo("101");
        assertThat(CellText.text(new BigDecimal("1.0E+20"))).isEqualTo("100000000000000000000");
        assertThat(CellText.text(new BigDecimal("0.30000000000000004"))).isEqualTo("0.3");
        assertThat(CellText.text(new BigDecimal("12.50"))).isEqualTo("12.5");
        assertThat(CellText.text(LocalDate.of(2026, 1, 2))).isEqualTo("2026-01-02");
        assertThat(CellText.text(LocalDateTime.of(2026, 1, 2, 9, 30))).isEqualTo("2026-01-02 09:30");
        assertThat(CellText.text(true)).isEqualTo("TRUE");
        assertThat(CellText.text(null)).isNull();
    }

    @Test
    void headerKeysIgnoreSpacesAndCaseSignaturePartsCollapseThem() {
        assertThat(CellText.headerKey(" 화면　ID ")).isEqualTo(CellText.headerKey("화면id"));
        assertThat(CellText.headerKey("화면 번호")).isEqualTo("화면번호");
        assertThat(CellText.signaturePart("  화면   설명\n내용 ")).isEqualTo("화면 설명 내용");
        assertThat(CellText.signaturePart(null)).isEmpty();
    }
}
