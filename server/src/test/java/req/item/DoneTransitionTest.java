package req.item;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/**
 * A 산출물 moves into 작성완료 only with every 필수 칸 filled, and out of it only with a reason that becomes its row
 * comment (req.flow.Transitions), whichever way the status cell comes: one cell, a paste or fill over rows, a new row,
 * an Excel import's batch. A refused cell keeps its value and says why; the rest of the batch is written.
 */
class DoneTransitionTest extends IntegrationTest {

    private static final String BLANK = "필수 칸이 비어 있습니다: 화면유형, 화면 내용. 모두 채워야 작성완료로 바꿉니다.";

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private UserPrincipal admin;
    private long p;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("D" + UUID.randomUUID().toString().substring(0, 8), "작성완료", null);
        projects.createBiz(p, "MG", "증거금");
    }

    private BatchResult create(ItemType type, Map<String, Object> values) {
        return items.apply(admin, p, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
    }

    private long screen(String name) {
        BatchResult r = create(ItemType.SCREEN, Map.of("name", name, "biz", "MG"));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private BatchResult edit(FieldEdit... e) {
        return items.apply(admin, p, new Batch(List.of(), List.of(e), List.of(), List.of(), List.of()));
    }

    private String status(long id) {
        return items.get(id).status();
    }

    private List<String> comments(long id) {
        return jdbc.sql("select c.body from comment c join comment_thread t on t.id = c.thread_id where t.item_id = ? and c.author_id = ? order by c.id")
                .param(id).param(admin.id()).query(String.class).list();
    }

    @Test
    void aCellIntoDoneWithARequiredCellBlankIsRefused_andGoesOnceFilled() {
        long s = screen("전표입력");
        BatchResult r = edit(new FieldEdit(s, "status", "작성완료"), new FieldEdit(s, "name", "전표 입력"));
        assertThat(r.rejected()).extracting(Rejection::itemId, Rejection::field, Rejection::code, Rejection::message)
                .containsExactly(tuple(s, "status", "BLANK_REQUIRED", BLANK));
        assertThat(status(s)).isEqualTo("작성중");
        assertThat(items.get(s).name()).as("the rest of the batch is written").isEqualTo("전표 입력");

        // the status cell first, the cells it needs after it, as a pasted row may have them: checked once filled
        r = edit(new FieldEdit(s, "status", "작성완료"), new FieldEdit(s, "fields.screen_type", "조회"), new FieldEdit(s, "fields.content", "전표를 넣습니다"));
        assertThat(r.rejected()).isEmpty();
        assertThat(status(s)).isEqualTo("작성완료");
        assertThat(comments(s)).isEmpty();
    }

    @Test
    void outOfDoneNeedsAReason_whichBecomesTheRowComment() {
        long s = screen("전표입력");
        assertThat(edit(new FieldEdit(s, "fields.screen_type", "조회"), new FieldEdit(s, "fields.content", "전표"), new FieldEdit(s, "status", "작성완료"))
                .rejected()).isEmpty();

        BatchResult r = edit(new FieldEdit(s, "status", "검토중"));
        assertThat(r.rejected()).extracting(Rejection::field, Rejection::code).containsExactly(tuple("status", "REASON_REQUIRED"));
        assertThat(r.rejected().getFirst().message()).isEqualTo("작성완료에서 바꾸려면 사유가 필요합니다. 상태 칸이나 상세에서 하나씩 바꾸면 사유를 묻습니다.");
        assertThat(status(s)).isEqualTo("작성완료");

        assertThat(edit(new FieldEdit(s, "status", "검토중", "  화면유형이 바뀝니다 ")).rejected()).isEmpty();
        assertThat(status(s)).isEqualTo("검토중");
        assertThat(comments(s)).containsExactly("작성완료 해제: 화면유형이 바뀝니다");
    }

    @Test
    void aPasteOverRowsRefusesEachCellOnItsOwn() {
        long blank = screen("빈 화면");
        long full = screen("다 쓴 화면");
        long done = screen("작성완료 화면");
        edit(new FieldEdit(full, "fields.screen_type", "조회"), new FieldEdit(full, "fields.content", "내용"));
        edit(new FieldEdit(done, "fields.screen_type", "조회"), new FieldEdit(done, "fields.content", "내용"), new FieldEdit(done, "status", "작성완료"));

        // a fill down the 상태 column: 작성완료 over three rows, then 작성중 over the same rows
        BatchResult r = edit(new FieldEdit(blank, "status", "작성완료"), new FieldEdit(full, "status", "작성완료"), new FieldEdit(done, "status", "작성완료"));
        assertThat(r.rejected()).extracting(Rejection::itemId, Rejection::code).containsExactly(tuple(blank, "BLANK_REQUIRED"));
        r = edit(new FieldEdit(blank, "status", "작성중"), new FieldEdit(full, "status", "작성중"), new FieldEdit(done, "status", "작성중"));
        assertThat(r.rejected()).extracting(Rejection::itemId, Rejection::code)
                .containsExactly(tuple(full, "REASON_REQUIRED"), tuple(done, "REASON_REQUIRED"));
        assertThat(List.of(status(blank), status(full), status(done))).containsExactly("작성중", "작성완료", "작성완료");
    }

    @Test
    void aNewRowAtDoneWithBlanksStartsAtTheFirstStatus() {
        BatchResult r = create(ItemType.SCREEN, Map.of("name", "새 화면", "biz", "MG", "status", "작성완료"));
        assertThat(r.rejected()).extracting(Rejection::createIndex, Rejection::field, Rejection::code, Rejection::message)
                .containsExactly(tuple(0, "status", "BLANK_REQUIRED", BLANK));
        assertThat(status(r.createdIds().getFirst())).as("the row is added all the same").isEqualTo("작성중");

        r = create(ItemType.SCREEN, Map.of("name", "다 쓴 새 화면", "biz", "MG", "status", "작성완료", "fields.screen_type", "조회", "fields.content", "내용"));
        assertThat(r.rejected()).isEmpty();
        assertThat(status(r.createdIds().getFirst())).isEqualTo("작성완료");
    }

    @Test
    void anImportsBatchIsHeldToTheSameRules() {
        long s = screen("전표입력");
        BatchResult r = items.applyImport(admin, p, new Batch(List.of(), List.of(new FieldEdit(s, "status", "작성완료")), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).extracting(Rejection::code, Rejection::message).containsExactly(tuple("BLANK_REQUIRED", BLANK));
        assertThat(status(s)).isEqualTo("작성중");
    }

    @Test
    void aProcessNeedsItsDocument() {
        BatchResult made = create(ItemType.PROCESS, Map.of("name", "출금 처리", "biz", "MG"));
        long prc = made.createdIds().getFirst();
        assertThat(edit(new FieldEdit(prc, "status", "작성완료")).rejected()).extracting(Rejection::message)
                .containsExactly("필수 칸이 비어 있습니다: 문서. 모두 채워야 작성완료로 바꿉니다.");
        jdbc.sql("insert into doc (item_id, text) values (?, '출금을 처리합니다') on conflict (item_id) do update set text = excluded.text").param(prc).update();
        assertThat(edit(new FieldEdit(prc, "status", "작성완료")).rejected()).isEmpty();
        assertThat(status(prc)).isEqualTo("작성완료");
    }

    @Test
    void otherStatusesMoveFreely() {
        long s = screen("전표입력");
        assertThat(edit(new FieldEdit(s, "status", "검토중")).rejected()).isEmpty();
        assertThat(edit(new FieldEdit(s, "status", "작성중")).rejected()).isEmpty();
        assertThat(comments(s)).isEmpty();
    }
}
