package req.flow;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import req.meta.FieldType;
import req.meta.ItemType;
import req.template.FieldDef;

/** The 산출물's moves into and out of 작성완료 as a table: what each needs and what a refused cell says. */
class TransitionsTest {

    private static final List<FieldDef> FIELDS = List.of(new FieldDef("summary", "개요", FieldType.TEXT, Map.of(), true, null),
            new FieldDef("note", "비고", FieldType.TEXT, Map.of(), false, null));

    @Test
    void doneIsNamedOnceAndOnlyForDeliverables() {
        for (ItemType t : ItemType.values()) {
            if (t.kind() == ItemType.Kind.DELIVERABLE) {
                assertThat(t.done()).as("%s", t).isEqualTo("작성완료");
                assertThat(t.defaultStatuses()).as("%s", t).contains(t.done());
            } else {
                assertThat(t.done()).as("%s", t).isNull();
            }
        }
    }

    @Test
    void intoDoneNeedsEveryRequiredCell() {
        var no = Transitions.refusal(ItemType.SCREEN, "작성중", "작성완료", FIELDS, Set.of("note"), false, null);
        assertThat(no).get().extracting(Transitions.Refusal::code).isEqualTo(Transitions.BLANK_REQUIRED);
        assertThat(no.get().message()).isEqualTo("필수 칸이 비어 있습니다: 개요. 모두 채워야 작성완료로 바꿉니다.");
        assertThat(Transitions.refusal(ItemType.SCREEN, "작성중", "작성완료", FIELDS, Set.of("summary"), false, null)).isEmpty();
        assertThat(Transitions.refusal(ItemType.SCREEN, null, "작성완료", FIELDS, Set.of("summary"), false, null)).as("a new row").isEmpty();
    }

    @Test
    void aProcessNeedsItsDocumentToo() {
        var no = Transitions.refusal(ItemType.PROCESS, "작성중", "작성완료", List.of(), Set.of(), true, null);
        assertThat(no).get().extracting(Transitions.Refusal::message).isEqualTo("필수 칸이 비어 있습니다: 문서. 모두 채워야 작성완료로 바꿉니다.");
        assertThat(Transitions.refusal(ItemType.PROCESS, "작성중", "작성완료", List.of(), Set.of(), false, null)).isEmpty();
        assertThat(Transitions.refusal(ItemType.SCREEN, "작성중", "작성완료", List.of(), Set.of(), true, null))
                .as("a 화면's document is not its content").isEmpty();
    }

    @Test
    void outOfDoneNeedsAReason() {
        var no = Transitions.refusal(ItemType.TABLE, "작성완료", "작성중", FIELDS, Set.of(), false, "  ");
        assertThat(no).get().extracting(Transitions.Refusal::code).isEqualTo(Transitions.REASON_REQUIRED);
        assertThat(no.get().message()).startsWith("작성완료에서 바꾸려면 사유가 필요합니다.");
        assertThat(Transitions.refusal(ItemType.TABLE, "작성완료", "작성중", FIELDS, Set.of(), false, "컬럼이 바뀝니다")).isEmpty();
        assertThat(Transitions.refusal(ItemType.TABLE, "작성완료", "작성중", FIELDS, Set.of(), false, "가".repeat(2001)))
                .get().extracting(Transitions.Refusal::message).isEqualTo("사유는 2,000자까지 씁니다.");
        assertThat(Transitions.posts(ItemType.TABLE, "작성완료", "작성중")).isTrue();
        assertThat(Transitions.comment(ItemType.TABLE, " 컬럼이 바뀝니다 ")).isEqualTo("작성완료 해제: 컬럼이 바뀝니다");
    }

    @Test
    void otherMovesAndOtherKindsGoFree() {
        assertThat(Transitions.refusal(ItemType.SCREEN, "작성중", "작성중", FIELDS, Set.of(), false, null)).isEmpty();
        assertThat(Transitions.refusal(ItemType.SCREEN, "작성완료", "작성완료", FIELDS, Set.of(), false, null)).as("no move").isEmpty();
        assertThat(Transitions.refusal(ItemType.SCREEN, null, "작성중", FIELDS, Set.of(), false, null)).isEmpty();
        assertThat(Transitions.refusal(ItemType.GOAL, "진행중", "완료", FIELDS, Set.of(), false, null)).isEmpty();
        assertThat(Transitions.posts(ItemType.SCREEN, "작성중", "작성완료")).isFalse();
    }
}
