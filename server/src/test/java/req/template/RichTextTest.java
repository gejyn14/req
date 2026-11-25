package req.template;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;
import req.meta.FieldType;
import tools.jackson.databind.json.JsonMapper;

/**
 * A RICH_TEXT value through the coercer, the boundary every write crosses. The projection cases and the link rules come
 * from {@code src/test/resources/richtext/projection.json}, which web/src/richtext/value.fixture.test.ts checks the
 * client's copy of the projection and of the link rule against.
 */
class RichTextTest {

    private static final JsonMapper JSON = JsonMapper.shared();
    private static final FieldDef BODY = new FieldDef("content", "요구 내용", FieldType.RICH_TEXT, Map.of(), true, null);

    @SuppressWarnings("unchecked")
    private static Map<String, Object> fixture() throws Exception {
        return JSON.readValue(Files.readString(Path.of("src/test/resources/richtext/projection.json")), Map.class);
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> co(Object raw) {
        return (Map<String, Object>) FieldCoercer.coerce(BODY, raw, null);
    }

    private static String refusal(Object raw) {
        return assertThatThrownBy(() -> co(raw)).isInstanceOf(FieldValueException.class).actual() instanceof FieldValueException e
                ? e.code() : null;
    }

    private static Map<String, Object> node(String type, Object... content) {
        Map<String, Object> n = new LinkedHashMap<>();
        n.put("type", type);
        if (content.length > 0) n.put("content", List.of(content));
        return n;
    }

    private static Map<String, Object> withAttrs(Map<String, Object> node, Map<String, Object> attrs) {
        node.put("attrs", attrs);
        return node;
    }

    private static Map<String, Object> text(String s, Map<?, ?>... marks) {
        Map<String, Object> n = node("text");
        if (marks.length > 0) n.put("marks", List.of(marks));
        n.put("text", s);
        return n;
    }

    private static Map<String, Object> p(String s) {
        return node("paragraph", text(s));
    }

    private static Map<String, Object> doc(Object... blocks) {
        return node("doc", blocks);
    }

    /** What a client sends: the stored shape, its text ignored. */
    private static Map<String, Object> value(Map<String, Object> doc) {
        return Map.of("doc", doc, "text", "client text");
    }

    private static Map<String, Object> link(String href) {
        Map<String, Object> attrs = new LinkedHashMap<>();
        attrs.put("href", href);
        attrs.put("target", "_blank");
        attrs.put("rel", "noopener noreferrer nofollow");
        attrs.put("class", null);
        attrs.put("title", null);
        return Map.of("type", "link", "attrs", attrs);
    }

    private static Map<String, Object> image(Object src) {
        Map<String, Object> attrs = new LinkedHashMap<>();
        attrs.put("src", src);
        attrs.put("alt", null);
        return withAttrs(node("image"), attrs);
    }

    @TestFactory
    @SuppressWarnings("unchecked")
    List<DynamicTest> projectionMatchesTheSharedCases() throws Exception {
        List<DynamicTest> out = new ArrayList<>();
        for (Map<String, Object> c : (List<Map<String, Object>>) fixture().get("cases")) {
            out.add(DynamicTest.dynamicTest((String) c.get("name"), () -> {
                Map<String, Object> v = co(value((Map<String, Object>) c.get("doc")));
                assertThat(v.get("text")).isEqualTo(c.get("text"));
                assertThat(v.get("doc")).isEqualTo(c.get("doc"));
            }));
        }
        return out;
    }

    @Test
    void plainTextBecomesAParagraphPerLineAndReadsBackTheSame() {
        Map<String, Object> v = co("첫 줄\r\n\n  들여쓴 셋째 줄 ");
        assertThat(v.get("doc")).isEqualTo(doc(p("첫 줄"), node("paragraph"), p("  들여쓴 셋째 줄")));
        assertThat(v.get("text")).isEqualTo("첫 줄\n\n  들여쓴 셋째 줄");
        assertThat(RichText.fromPlain("가\n나").get("text")).isEqualTo("가\n나");
        assertThat(co(123)).containsEntry("text", "123");
        assertThat(co(" \n ")).isNull();
    }

    @Test
    void theServerDerivesTextAndNeverKeepsTheClients() {
        assertThat(co(value(doc(p("본문"))))).isEqualTo(Map.of("doc", doc(p("본문")), "text", "본문"));
        assertThat(co(Map.of("doc", doc(p("본문"))))).containsEntry("text", "본문");
    }

    @Test
    void anEmptyDocIsNoValueButAnImageAloneIsOne() {
        assertThat(co(value(doc(node("paragraph"))))).isNull();
        assertThat(co(value(doc(node("paragraph", text(" ")), node("paragraph", node("hardBreak")))))).isNull();
        assertThat(co(value(doc(image("attachment:7"))))).containsEntry("text", "");
        assertThat(co(value(doc(node("horizontalRule"))))).isNotNull();
    }

    @Test
    void refusesNodesOutsideTheAllowlist() {
        for (String type : List.of("iframe", "mention", "taskList", "details", "script", "youtube")) {
            assertThat(refusal(value(doc(node(type))))).as(type).isEqualTo("RICH_TEXT_NODE");
        }
        assertThat(refusal(value(doc(node("paragraph", node("taskItem", text("x"))))))).isEqualTo("RICH_TEXT_NODE");
    }

    @Test
    void refusesAllowedNodesInPlacesTheEditorNeverPutsThem() {
        assertThat(refusal(value(doc(text("맨 위의 글자"))))).isEqualTo("RICH_TEXT_INVALID");
        assertThat(refusal(value(doc(node("paragraph", p("문단 안의 문단")))))).isEqualTo("RICH_TEXT_INVALID");
        assertThat(refusal(value(doc(node("doc", p("x")))))).isEqualTo("RICH_TEXT_INVALID");
        assertThat(refusal(value(node("paragraph", text("doc 아닌 뿌리"))))).isEqualTo("RICH_TEXT_INVALID");
        assertThat(refusal(value(doc(node("bulletList", p("listItem 없이")))))).isEqualTo("RICH_TEXT_INVALID");
        assertThat(refusal(Map.of("type", "doc"))).isEqualTo("RICH_TEXT_INVALID");
        assertThat(refusal(value(doc(node("paragraph", node("text")))))).isEqualTo("RICH_TEXT_INVALID");
    }

    @Test
    void refusesMarksOutsideTheAllowlist() {
        for (String mark : List.of("highlight", "textStyle", "subscript", "superscript", "comment")) {
            assertThat(refusal(value(doc(node("paragraph", text("x", Map.of("type", mark))))))).as(mark).isEqualTo("RICH_TEXT_MARK");
        }
        Map<String, Object> ok = co(value(doc(node("paragraph", text("x", Map.of("type", "bold"), Map.of("type", "italic"),
                Map.of("type", "underline"), Map.of("type", "strike"), Map.of("type", "code"), link("https://x.example"))))));
        assertThat(ok).containsEntry("text", "x");
    }

    @Test
    void refusesAttributesTheEditorDoesNotHave() {
        assertThat(refusal(value(doc(withAttrs(node("heading", text("h4")), Map.of("level", 4)))))).isEqualTo("RICH_TEXT_INVALID");
        assertThat(refusal(value(doc(withAttrs(node("paragraph", text("x")), Map.of("style", "color:red")))))).isEqualTo("RICH_TEXT_INVALID");
        Map<String, Object> classed = new LinkedHashMap<>(link("https://x.example"));
        classed.put("attrs", Map.of("href", "https://x.example", "class", "backdrop"));
        assertThat(refusal(value(doc(node("paragraph", text("x", classed)))))).isEqualTo("RICH_TEXT_INVALID");
        Map<String, Object> extra = node("paragraph", text("x"));
        extra.put("onclick", "alert(1)");
        assertThat(refusal(value(doc(extra)))).isEqualTo("RICH_TEXT_INVALID");
    }

    @Test
    void anImageMustShowAnAttachment() {
        assertThat(co(value(doc(image("attachment:42"))))).isNotNull();
        for (Object src : new Object[] {"https://x.example/a.png", "data:image/png;base64,AAAA", "attachment:abc", "attachment:",
                "/api/attachments/5", "attachment:5 ", 5, null}) {
            assertThat(refusal(value(doc(image(src))))).as(String.valueOf(src)).isEqualTo("RICH_TEXT_IMAGE");
        }
        assertThat(refusal(value(doc(node("image"))))).isEqualTo("RICH_TEXT_IMAGE");
    }

    @Test
    @SuppressWarnings("unchecked")
    void linksGoOnlyToTheWebMailOrThisApp() throws Exception {
        Map<String, List<String>> hrefs = (Map<String, List<String>>) fixture().get("hrefs");
        for (String href : hrefs.get("allowed")) {
            assertThat(co(value(doc(node("paragraph", text("x", link(href))))))).as(href).isNotNull();
        }
        for (String href : hrefs.get("refused")) {
            assertThat(refusal(value(doc(node("paragraph", text("x", link(href))))))).as(href).isEqualTo("RICH_TEXT_LINK");
        }
    }

    @Test
    void refusesADocOverTheLimitWithAKoreanReason() {
        String line = "가".repeat(100);
        List<Object> blocks = new ArrayList<>();
        for (int i = 0; i < RichText.MAX_BYTES / 300 + 10; i++) blocks.add(p(line));
        Map<String, Object> big = value(doc(blocks.toArray()));
        FieldValueException e = (FieldValueException) assertThatThrownBy(() -> co(big)).isInstanceOf(FieldValueException.class).actual();
        assertThat(e.code()).isEqualTo("RICH_TEXT_TOO_LARGE");
        assertThat(e.getMessage()).contains("본문").contains("256KB");
        assertThat(refusal(String.join("\n", java.util.Collections.nCopies(RichText.MAX_BYTES / 300 + 10, line)))).isEqualTo("RICH_TEXT_TOO_LARGE");
        assertThat(co(String.join("\n", java.util.Collections.nCopies(RichText.MAX_BYTES / 400, line)))).isNotNull();
    }

    @Test
    void readsTheTextAndTheImagesOfAStoredValue() {
        Map<String, Object> v = co(value(doc(p("본문"), image("attachment:7"), node("bulletList", node("listItem", image("attachment:9"))))));
        assertThat(RichText.textOf(v)).isEqualTo("본문");
        assertThat(RichText.textOf("LONG_TEXT 시절의 값")).isEqualTo("LONG_TEXT 시절의 값");
        assertThat(RichText.textOf(null)).isNull();
        assertThat(RichText.attachmentIds(v)).isEqualTo(Set.of(7L, 9L));
        assertThat(RichText.attachmentIds("문자열")).isEmpty();
    }
}
