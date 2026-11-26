package req.doc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The server reads Yjs updates without Yjs. Each case in {@code src/test/resources/doc/yjs.json} was made by real Yjs
 * (web/src/doc/yjsFixtures.test.ts), with what Yjs itself reads from it: per client, the clocks of its structs and of
 * its deletes, and its state vector.
 */
class YUpdateTest {

    static JsonNode fixture() throws Exception {
        return JsonMapper.shared().readTree(Files.readString(Path.of("src/test/resources/doc/yjs.json")));
    }

    static byte[] bytes(JsonNode n) {
        return Base64.getDecoder().decode(n.asString());
    }

    private static Map<Long, List<List<Long>>> ranges(JsonNode n) {
        Map<Long, List<List<Long>>> out = new TreeMap<>();
        for (var e : n.properties()) {
            List<List<Long>> list = new ArrayList<>();
            for (JsonNode r : e.getValue()) list.add(List.of(r.get(0).asLong(), r.get(1).asLong()));
            out.put(Long.parseLong(e.getKey()), list);
        }
        return out;
    }

    private static Map<Long, List<List<Long>>> ranges(Map<Long, Ranges> m) {
        Map<Long, List<List<Long>>> out = new TreeMap<>();
        m.forEach((client, r) -> {
            if (!r.isEmpty()) out.put(client, r.pairs().stream().map(p -> List.of(p[0], p[1])).toList());
        });
        return out;
    }

    @TestFactory
    List<DynamicTest> readsWhatYjsReads() throws Exception {
        List<DynamicTest> tests = new ArrayList<>();
        for (JsonNode c : fixture().get("updates")) {
            tests.add(DynamicTest.dynamicTest(c.get("name").asString(), () -> {
                Coverage got = YUpdate.read(bytes(c.get("update")));
                assertThat(ranges(got.structs())).as("structs").isEqualTo(ranges(c.get("structs")));
                assertThat(ranges(got.deletes())).as("deletes").isEqualTo(ranges(c.get("deletes")));
                Map<Long, Long> sv = new TreeMap<>();
                for (var e : c.get("stateVector").properties()) sv.put(Long.parseLong(e.getKey()), e.getValue().asLong());
                assertThat(new TreeMap<>(got.stateVector())).as("state vector").isEqualTo(sv);
            }));
        }
        return tests;
    }

    @Test
    void aSnapshotCoversTheLogItWasMadeFrom() throws Exception {
        JsonNode f = fixture().get("compaction");
        Coverage snapshot = YUpdate.read(bytes(f.get("snapshot")));
        for (JsonNode u : f.get("log")) assertThat(snapshot.covers(YUpdate.read(bytes(u)))).isTrue();
    }

    @Test
    void aSnapshotThatMissesAnInsertDoesNotCoverTheLog() throws Exception {
        JsonNode f = fixture().get("compaction");
        Coverage lacking = YUpdate.read(bytes(f.get("lacksInsert")));
        List<Boolean> covered = new ArrayList<>();
        for (JsonNode u : f.get("log")) covered.add(lacking.covers(YUpdate.read(bytes(u))));
        assertThat(covered).containsExactly(true, true, true, false, false);
    }

    @Test
    void aSnapshotThatMissesOnlyADeleteDoesNotCoverTheLog() throws Exception {
        JsonNode f = fixture().get("compaction");
        Coverage lacking = YUpdate.read(bytes(f.get("lacksDelete")));
        JsonNode log = f.get("log");
        Coverage delete = YUpdate.read(bytes(log.get(log.size() - 1)));
        assertThat(delete.structs()).as("the last update only deletes").allSatisfy((client, r) -> assertThat(r.isEmpty()).isTrue());
        assertThat(lacking.stateVector()).isEqualTo(YProtocol.stateVector(bytes(f.get("lacksDeleteStateVector"))));
        assertThat(lacking.covers(delete)).isFalse();
    }

    @Test
    void theLogTogetherKnowsWhatTheSnapshotKnows() throws Exception {
        JsonNode f = fixture().get("compaction");
        Coverage all = new Coverage();
        for (JsonNode u : f.get("log")) all.add(YUpdate.read(bytes(u)));
        Coverage snapshot = YUpdate.read(bytes(f.get("snapshot")));
        assertThat(all.stateVector()).isEqualTo(snapshot.stateVector());
        assertThat(all.stateVector()).isEqualTo(YProtocol.stateVector(bytes(f.get("stateVector"))));
        assertThat(all.covers(snapshot)).isTrue();
    }

    @Test
    void refusesBytesThatAreNotAnUpdate() throws Exception {
        byte[] good = bytes(fixture().get("updates").get(0).get("update"));
        Map<String, byte[]> bad = new LinkedHashMap<>();
        bad.put("cut short", Arrays.copyOf(good, good.length - 1));
        byte[] trailing = Arrays.copyOf(good, good.length + 1);
        bad.put("a byte after the delete set", trailing);
        bad.put("nothing", new byte[0]);
        bad.put("more clients than bytes", new byte[] {(byte) 0xff, (byte) 0xff, 0x7f});
        bad.put("a content kind Yjs has no reader for", new byte[] {1, 1, 7, 0, 11, 0});
        bad.put("a varint past 2^53", new byte[] {1, 1, (byte) 0xff, (byte) 0xff, (byte) 0xff, (byte) 0xff, (byte) 0xff, (byte) 0xff,
                (byte) 0xff, (byte) 0xff, 0x7f, 0, 0, 0});
        bad.forEach((name, b) -> assertThatThrownBy(() -> YUpdate.read(b)).as(name).isInstanceOf(YFormatException.class));
    }

    @Test
    void rangesMergeAndContain() {
        Ranges r = new Ranges();
        r.add(5, 7);
        r.add(0, 2);
        r.add(2, 3);
        r.add(6, 10);
        assertThat(r.pairs()).containsExactly(new long[] {0, 3}, new long[] {5, 10});
        assertThat(r.runFromZero()).isEqualTo(3);
        Ranges inner = new Ranges();
        inner.add(5, 6);
        inner.add(1, 3);
        assertThat(r.contains(inner)).isTrue();
        inner.add(3, 4);
        assertThat(r.contains(inner)).isFalse();
    }
}
