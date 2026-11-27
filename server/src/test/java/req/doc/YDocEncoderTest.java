package req.doc;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/**
 * The server's own Yjs (a 현행 분석 document) against what the editor makes: web/src/analysis/ydocFixtures.test.ts reads
 * these updates with real Yjs and compares them with y-tiptap's fragment of the same documents. This test keeps the
 * updates it checked in {@code ydoc-updates.json}; {@code YDOC_WRITE=1} writes them again after a change of the encoder.
 */
class YDocEncoderTest {

    private static final JsonMapper JSON = JsonMapper.shared();
    private static final Path UPDATES = Path.of("src/test/resources/doc/ydoc-updates.json");

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> docs() throws IOException {
        try (InputStream in = YDocEncoderTest.class.getResourceAsStream("/doc/analysis-docs.json")) {
            Map<String, Object> f = JSON.readValue(in, LinkedHashMap.class);
            return (List<Map<String, Object>>) f.get("docs");
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> doc(List<Map<String, Object>> docs, int i) {
        return (Map<String, Object>) docs.get(i).get("doc");
    }

    private static String b64(byte[] b) {
        return Base64.getEncoder().encodeToString(b);
    }

    private static Map<String, Object> made() throws IOException {
        List<Map<String, Object>> docs = docs();
        List<Map<String, Object>> fills = new ArrayList<>();
        for (int i = 0; i < docs.size(); i++) {
            // in this order: Map.of's order changes from one JVM to the next, and the file is compared as text
            Map<String, Object> fill = new LinkedHashMap<>();
            fill.put("name", docs.get(i).get("name"));
            fill.put("update", b64(YDocEncoder.fill(1, "default", doc(docs, i))));
            fills.add(fill);
        }
        byte[] first = YDocEncoder.fill(7, "default", doc(docs, 0));
        byte[] second = YDocEncoder.replace(9, "default", doc(docs, 1), YUpdate.read(first).structs());
        Map<String, Object> replace = new LinkedHashMap<>();
        replace.put("from", docs.get(0).get("name"));
        replace.put("to", docs.get(1).get("name"));
        replace.put("first", b64(first));
        replace.put("second", b64(second));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("generatedBy", "server/src/test/java/req/doc/YDocEncoderTest.java");
        out.put("fills", fills);
        out.put("replace", replace);
        return out;
    }

    @Test
    void updatesAreTheCheckedOnes() throws IOException {
        String now = JSON.writerWithDefaultPrettyPrinter().writeValueAsString(made()) + "\n";
        if ("1".equals(System.getenv("YDOC_WRITE"))) Files.writeString(UPDATES, now, StandardCharsets.UTF_8);
        assertThat(Files.readString(UPDATES, StandardCharsets.UTF_8)).isEqualTo(now);
    }

    @Test
    void theServerReadsWhatItWrote() throws IOException {
        List<Map<String, Object>> docs = docs();
        for (int i = 0; i < docs.size(); i++) {
            byte[] u = YDocEncoder.fill(3, "default", doc(docs, i));
            Coverage c = YUpdate.read(u);
            assertThat(c.deletes()).isEmpty();
            if (!c.structs().isEmpty()) assertThat(c.stateVector()).containsOnlyKeys(3L);
        }
        byte[] first = YDocEncoder.fill(7, "default", doc(docs, 0));
        Coverage a = YUpdate.read(first);
        Coverage b = YUpdate.read(YDocEncoder.replace(9, "default", doc(docs, 1), a.structs()));
        assertThat(b.deletes().get(7L).pairs()).containsExactlyElementsOf(a.structs().get(7L).pairs());
    }

    @Test
    void numbersAreWrittenAsLib0WritesThem() {
        YProtocol.Writer w = new YProtocol.Writer();
        YDocEncoder.any(w, 2, 0);
        YDocEncoder.any(w, -1, 0);
        YDocEncoder.any(w, 100, 0);
        YDocEncoder.any(w, 0.5, 0);
        YDocEncoder.any(w, 0.1, 0);
        assertThat(w.bytes()).containsExactly(125, 2, 125, 0x41, 125, 0x80 | 36, 1, 124, 0x3f, 0, 0, 0, 123, 0x3f, 0xb9, 0x99, 0x99, 0x99, 0x99, 0x99,
                0x9a);
    }
}
