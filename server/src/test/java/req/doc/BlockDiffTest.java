package req.doc;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import req.doc.BlockDiff.Block;
import req.doc.BlockDiff.Change;
import req.doc.BlockDiff.Edit;
import req.doc.BlockDiff.Kind;

/** 기준선 비교 of a document: what changed, block by block (paragraphs, headings, list items, table rows, pictures). */
class BlockDiffTest {

    private static Map<String, Object> node(String type, Object... content) {
        Map<String, Object> n = new LinkedHashMap<>();
        n.put("type", type);
        if (content.length > 0) n.put("content", List.of(content));
        return n;
    }

    private static Map<String, Object> text(String s) {
        return Map.of("type", "text", "text", s);
    }

    private static Map<String, Object> bold(String s) {
        return Map.of("type", "text", "text", s, "marks", List.of(Map.of("type", "bold")));
    }

    private static Map<String, Object> p(String s) {
        return node("paragraph", text(s));
    }

    private static Map<String, Object> h(int level, String s) {
        Map<String, Object> n = node("heading", text(s));
        n.put("attrs", Map.of("level", level));
        return n;
    }

    private static Map<String, Object> row(String... cells) {
        List<Object> cs = new ArrayList<>();
        for (String c : cells) cs.add(node("tableCell", p(c)));
        return node("tableRow", cs.toArray());
    }

    private static Map<String, Object> image(long attachment) {
        Map<String, Object> n = node("image");
        n.put("attrs", Map.of("src", "/api/attachments/" + attachment));
        return n;
    }

    private static Map<String, Object> doc(Object... blocks) {
        return node("doc", blocks);
    }

    private static List<Edit> diff(Map<String, Object> before, Map<String, Object> after) {
        return BlockDiff.diff(BlockDiff.blocks(before), BlockDiff.blocks(after));
    }

    @Test
    void aParagraphRewrittenBetweenOthersIsOneChangedBlockWithBothTexts() {
        List<Edit> edits = diff(doc(h(1, "주문 등록"), p("주문을 받는다."), p("재고를 본다.")),
                doc(h(1, "주문 등록"), p("주문을 받고 확인을 보낸다."), p("재고를 본다.")));

        assertThat(edits).containsExactly(new Edit(Change.CHANGED, new Block(Kind.PARAGRAPH, 0, "주문을 받는다."),
                new Block(Kind.PARAGRAPH, 0, "주문을 받고 확인을 보낸다.")));
    }

    @Test
    void anAddedHeadingARemovedTableRowAndAnAddedPictureAreEachTheirOwnEdit() {
        Map<String, Object> table = node("table", row("항목", "설명"), row("계좌", "10자리"), row("금액", "원"));
        Map<String, Object> shorter = node("table", row("항목", "설명"), row("금액", "원"));
        List<Edit> edits = diff(doc(p("머리말"), table), doc(p("머리말"), h(2, "검증"), shorter, image(12)));

        assertThat(edits).containsExactly(
                new Edit(Change.ADDED, null, new Block(Kind.HEADING, 2, "검증")),
                new Edit(Change.REMOVED, new Block(Kind.TABLE_ROW, 0, "계좌 | 10자리"), null),
                new Edit(Change.ADDED, null, new Block(Kind.IMAGE, 0, "/api/attachments/12")));
    }

    @Test
    void aListItemAddedInAListIsAnAddedListItem() {
        Map<String, Object> before = doc(node("bulletList", node("listItem", p("하나")), node("listItem", p("둘"))));
        Map<String, Object> after = doc(node("bulletList", node("listItem", p("하나")), node("listItem", p("둘")), node("listItem", p("셋"))));

        assertThat(diff(before, after)).containsExactly(new Edit(Change.ADDED, null, new Block(Kind.LIST_ITEM, 0, "셋")));
    }

    @Test
    void restylingBlankLinesAndAHeadingLevelAreTold() {
        assertThat(diff(doc(p("굵게 바꾼 문단")), doc(node("paragraph", bold("굵게 바꾼 문단")), node("paragraph")))).isEmpty();
        assertThat(diff(doc(h(2, "범위")), doc(h(3, "범위"))))
                .containsExactly(new Edit(Change.CHANGED, new Block(Kind.HEADING, 2, "범위"), new Block(Kind.HEADING, 3, "범위")));
    }

    @Test
    void aDocumentWrittenSinceIsAllAddedAndOneEmptiedIsAllRemoved() {
        Map<String, Object> written = doc(h(1, "제목"), p("본문"));

        assertThat(diff(null, written)).extracting(Edit::change).containsExactly(Change.ADDED, Change.ADDED);
        assertThat(diff(written, doc(node("paragraph")))).extracting(Edit::change).containsExactly(Change.REMOVED, Change.REMOVED);
    }

    @Test
    void aLongDocumentWithOneParagraphChangedFindsJustThatOneAndARewriteStillEnds() {
        List<Object> before = new ArrayList<>();
        List<Object> after = new ArrayList<>();
        List<Object> rewritten = new ArrayList<>();
        for (int i = 0; i < 5_000; i++) {
            before.add(p("문단 " + i));
            after.add(p(i == 2_500 ? "바뀐 문단" : "문단 " + i));
            rewritten.add(p("다시 쓴 문단 " + i));
        }

        assertThat(diff(doc(before.toArray()), doc(after.toArray()))).containsExactly(
                new Edit(Change.CHANGED, new Block(Kind.PARAGRAPH, 0, "문단 2500"), new Block(Kind.PARAGRAPH, 0, "바뀐 문단")));
        long t0 = System.nanoTime();
        List<Edit> all = diff(doc(before.toArray()), doc(rewritten.toArray()));
        assertThat(all).hasSize(5_000).allMatch(e -> e.change() == Change.CHANGED);
        assertThat((System.nanoTime() - t0) / 1_000_000).isLessThan(2_000);
    }
}
