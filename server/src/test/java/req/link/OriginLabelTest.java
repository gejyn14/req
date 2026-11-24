package req.link;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import req.meta.ItemType;

class OriginLabelTest {

    @Test
    void labels() {
        assertThat(OriginLabel.of(ItemType.SCREEN, "CURRENT", 0)).isEqualTo("현행");
        assertThat(OriginLabel.of(ItemType.SCREEN, "CURRENT", 2)).isEqualTo("변경");
        assertThat(OriginLabel.of(ItemType.SCREEN, "NEW", 0)).isEqualTo("신규");
        assertThat(OriginLabel.of(ItemType.SCREEN, "NEW", 3)).isEqualTo("신규");
        assertThat(OriginLabel.of(ItemType.SCREEN_IO, "CURRENT", 1)).isEqualTo("변경");
        assertThat(OriginLabel.of(ItemType.BA_REQ, "CURRENT", 0)).isEmpty();
        assertThat(OriginLabel.of(ItemType.GOAL, "NEW", 0)).isEmpty();
    }
}
