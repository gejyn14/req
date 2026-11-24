package req.item;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class SortKeysTest {

    @Test
    void matchesFractionalIndexing() {
        assertThat(SortKeys.between(null, null)).isEqualTo("a0");
        assertThat(SortKeys.between("a0", null)).isEqualTo("a1");
        assertThat(SortKeys.between("a1", null)).isEqualTo("a2");
        assertThat(SortKeys.between(null, "a0")).isEqualTo("Zz");
        assertThat(SortKeys.between("a1", "a2")).isEqualTo("a1V");
        assertThat(SortKeys.between("a0", "a1")).isEqualTo("a0V");
        assertThat(SortKeys.between("a0V", "a1")).isEqualTo("a0l");
        assertThat(SortKeys.between("Zz", "a0")).isEqualTo("ZzV");
        assertThat(SortKeys.between("az", null)).isEqualTo("b00");
        assertThat(SortKeys.between(null, "Z0")).isEqualTo("Yzz");
    }

    @Test
    void rejectsBadInput() {
        assertThatThrownBy(() -> SortKeys.between("a1", "a1")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> SortKeys.between("a2", "a1")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> SortKeys.between("a10", null)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> SortKeys.between("!", null)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void thousandFrontInsertsStayOrdered() {
        String first = "a0";
        List<String> keys = new ArrayList<>(List.of(first));
        for (int i = 0; i < 1000; i++) {
            first = SortKeys.between(null, first);
            keys.add(0, first);
        }
        for (int i = 1; i < keys.size(); i++) assertThat(keys.get(i - 1).compareTo(keys.get(i))).isNegative();
        assertThat(keys).allSatisfy(k -> assertThat(k.length()).isLessThanOrEqualTo(6));
    }

    @Test
    void thousandInsertsBetweenTwoKeysStayOrdered() {
        String lo = "a0";
        String hi = "a1";
        List<String> keys = new ArrayList<>(List.of(lo, hi));
        for (int i = 0; i < 1000; i++) {
            hi = SortKeys.between(lo, hi);
            keys.add(1, hi);
        }
        for (int i = 1; i < keys.size(); i++) assertThat(keys.get(i - 1).compareTo(keys.get(i))).isNegative();
    }
}
