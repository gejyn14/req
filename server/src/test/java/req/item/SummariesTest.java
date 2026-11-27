package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import req.change.Summary.Line;

/** A changed value as a summary line shows it: whole when short, the part around the change when long. */
class SummariesTest {

    @Test
    void aShortValueShowsWhole() {
        assertThat(Summaries.changed("1:fields.length", "C0 길이", null, "20")).isEqualTo(new Line("1:fields.length", "C0 길이", "없음", "20", null));
    }

    /** Finding 4: cut to 30 characters, both values read the same, and the line said nothing. */
    @Test
    void aSentenceAddedPastThe30thCharacterShowsTheEndWithIt() {
        String before = "주문 원장 테이블은 모든 주문의 상태와 금액을 날짜별로 저장한다.";
        assertThat(Summaries.changed("1:fields.desc", "설명", before, before + " 음수 금액은 0으로 둔다."))
                .isEqualTo(new Line("1:fields.desc", "설명", "…날짜별로 저장한다.", "…날짜별로 저장한다. 음수 금액은 0으로 둔다.", null));
    }

    @Test
    void aWordChangedPastThe30thCharacterShowsTheWordsAroundIt() {
        String before = "주문 원장 테이블은 모든 주문의 상태와 금액을 날짜별로 저장하고 매일 밤 정리한다.";
        assertThat(Summaries.changed("1:fields.desc", "설명", before, before.replace("매일", "매주")))
                .isEqualTo(new Line("1:fields.desc", "설명", "…날짜별로 저장하고 매일…", "…날짜별로 저장하고 매주…", null));
    }

    @Test
    void onlySpacesChangedSaysTheFieldChanged() {
        assertThat(Summaries.changed("1:fields.desc", "설명", "주문을  저장한다.", "주문을 저장한다."))
                .isEqualTo(Line.of("1:fields.desc", "설명 바뀜"));
    }
}
