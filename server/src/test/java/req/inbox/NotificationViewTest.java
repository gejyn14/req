package req.inbox;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import req.change.Summary;

/** The bell says each note as whole sentences, with 을 or 를 and 이 or 가 as the word is read (F49). */
class NotificationViewTest {

    private static String say(NoteKind kind, String code, int count, Map<String, Object> d, Summary changes) {
        return NotificationView.summary(kind, "김민준", code, count, d, changes);
    }

    @Test
    void 영향확인_namesWhatChangedAndWhatToDo() {
        Summary length = Summary.of(new Summary.Line("t:c0:length", "C0 길이", null, "20", null));
        assertThat(say(NoteKind.IMPACT, "TBL-00139", 1, Map.of(), length)).isEqualTo("TBL-00139의 C0 길이가 바뀌었습니다. 내 항목 1개를 다시 보세요");
        assertThat(say(NoteKind.IMPACT, "TBL-00130", 37, Map.of(), null)).isEqualTo("TBL-00130이 바뀌었습니다. 내 항목 37개를 다시 보세요");
        Summary two = Summary.of(List.of(new Summary.Line("a", "이름", "가", "나", null), Summary.Line.of("b", "C3 삭제")));
        assertThat(say(NoteKind.IMPACT, "TBL-00139", 2, Map.of(), two)).isEqualTo("TBL-00139가 바뀌었습니다. 내 항목 2개를 다시 보세요");
        // a link that came or went past 설계 확정: the item's 연결 changed, and the line below names which
        Summary linked = Summary.of(new Summary.Line("7:link:REQ_ITEM:9:ADDED", "관련 요구사항 추가", null, "REQ-B-0002", null));
        assertThat(say(NoteKind.IMPACT, "TBL-00139", 1, Map.of(), linked)).isEqualTo("TBL-00139의 연결이 바뀌었습니다. 내 항목 1개를 다시 보세요");
    }

    @Test
    void 담당자_saysWhoMadeMeIt() {
        assertThat(say(NoteKind.ASSIGNED, "REQ-H-0002", 1, Map.of(), null)).isEqualTo("김민준님이 나를 REQ-H-0002의 담당자로 정했습니다");
        assertThat(say(NoteKind.ASSIGNED, "REQ-H-0002", 3, Map.of(), null)).isEqualTo("김민준님이 나를 항목 3개의 담당자로 정했습니다");
    }

    @Test
    void aClosedRoundSays확인완료_andAnyOtherStatusMoveIsOneSentence() {
        assertThat(say(NoteKind.CONFIRM_RESULT, "REQ-B-0001", 1, Map.of("confirmed", true, "closed", true), null))
                .isEqualTo("김민준님이 확인했습니다 (확인완료)");
        assertThat(say(NoteKind.STATUS, "REQ-H-0002", 1, Map.of("from", "제출", "to", "분석중"), null)).isEqualTo("김민준님이 REQ-H-0002 분석을 시작했습니다");
        assertThat(say(NoteKind.STATUS, "REQ-H-0002", 1, Map.of("from", "분석중", "to", "반영완료"), null))
                .isEqualTo("김민준님이 REQ-H-0002 상태를 분석중에서 반영완료로 바꿨습니다");
        assertThat(say(NoteKind.STATUS, "REQ-H-0002", 1, Map.of("from", "반영완료", "to", "분석중"), null))
                .isEqualTo("김민준님이 REQ-H-0002 상태를 반영완료에서 분석중으로 바꿨습니다");
    }
}
