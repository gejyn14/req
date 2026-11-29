package req.inbox;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import req.change.Summary;
import req.item.ItemLabel;
import req.meta.ItemType;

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

    private static InboxRepository.Placed placed(long id, ItemType type, String code, String name) {
        return new InboxRepository.Placed(new ItemLabel(id, type, code, name), null);
    }

    private static NotificationView linked(Summary changes, Map<Long, InboxRepository.Placed> placed) {
        InboxRepository.Row r = new InboxRepository.Row(1, NoteKind.LINKED, new ItemLabel(4, ItemType.SCREEN, "SUPU30VO01", "해지 이자 계산"), 2, "김민준",
                changes.lines().size(), Map.of(), Instant.EPOCH, false, changes);
        return NotificationView.of(r, placed);
    }

    /** 10: links added say what of mine went to what, by the other end, not "연결 N건을 바꿨습니다" over a list of codes. */
    @Test
    void linksAdded_sayWhichOfMineWentToWhich() {
        Map<Long, InboxRepository.Placed> placed = Map.of(
                1L, placed(1, ItemType.SCREEN, "SUU2RT701", "예금 해지"), 2L, placed(2, ItemType.SCREEN, "SUPU2RT701", "해지 이자 계산"),
                8L, placed(8, ItemType.BA_REQ, "REQ-B-0002", "예상 이자"), 9L, placed(9, ItemType.BA_REQ, "REQ-B-0001", "해지"),
                6L, placed(6, ItemType.TABLE, "TBL-0003", "이자"),
                7L, new InboxRepository.Placed(new ItemLabel(7, ItemType.TABLE_COLUMN, "C0", "고객 번호"), new ItemLabel(5, ItemType.TABLE, "TBL-0002", "고객")));
        Summary four = Summary.of(List.of(
                new Summary.Line("link:REQ_ITEM:1:9", "SUU2RT701 관련 요구사항 추가", null, "REQ-B-0001", null),
                new Summary.Line("link:REQ_ITEM:2:9", "SUPU2RT701 관련 요구사항 추가", null, "REQ-B-0001", null),
                new Summary.Line("link:REQ_ITEM:1:8", "SUU2RT701 관련 요구사항 추가", null, "REQ-B-0002", null),
                new Summary.Line("link:REQ_ITEM:2:8", "SUPU2RT701 관련 요구사항 추가", null, "REQ-B-0002", null)));
        NotificationView v = linked(four, placed);
        assertThat(v.summary()).isEqualTo("김민준님이 내 항목 2개를 BA 요구사항 2건에 연결했습니다");
        assertThat(v.changes()).isEqualTo("REQ-B-0001 ← 예금 해지, 해지 이자 계산\nREQ-B-0002 ← 예금 해지, 해지 이자 계산");

        // one of mine by name and one end by code; a child by its parent's code and its own; ends of two kinds by kind
        Summary one = Summary.of(new Summary.Line("link:USES:2:6", "SUPU2RT701 사용 추가", null, "TBL-0003", null));
        assertThat(linked(one, placed).summary()).isEqualTo("김민준님이 해지 이자 계산을 TBL-0003에 연결했습니다");
        Summary mixed = Summary.of(List.of(one.lines().getFirst(),
                new Summary.Line("link:REQ_ITEM:7:9", "TBL-0002 C0 관련 요구사항 추가", null, "REQ-B-0001", null)));
        assertThat(linked(mixed, placed).summary()).isEqualTo("김민준님이 내 항목 2개를 테이블 1건, BA 요구사항 1건에 연결했습니다");
        assertThat(linked(mixed, placed).changes()).isEqualTo("TBL-0003 ← 해지 이자 계산\nREQ-B-0001 ← TBL-0002 C0");
        // an item gone since: its code from the line
        assertThat(linked(one, Map.of()).summary()).isEqualTo("김민준님이 SUPU2RT701을 TBL-0003에 연결했습니다");
        assertThat(linked(mixed, Map.of()).summary()).isEqualTo("김민준님이 내 항목 2개를 항목 2건에 연결했습니다");

        // a link taken away, or lines the note no longer holds: how many changed, and the lines as they are
        Summary gone = Summary.of(List.of(four.lines().getFirst(), new Summary.Line("link:REQ_ITEM:2:9", "SUPU2RT701 관련 요구사항 삭제", null, "REQ-B-0001", null)));
        assertThat(linked(gone, placed).summary()).isEqualTo("김민준님이 연결 2건을 바꿨습니다");
        assertThat(linked(gone, placed).changes()).isEqualTo(gone.text());
        assertThat(linked(new Summary(four.lines(), 56), placed).summary()).isEqualTo("김민준님이 연결 60건을 바꿨습니다");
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
