package req.doc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static req.doc.YUpdateTest.bytes;
import static req.doc.YUpdateTest.fixture;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import req.doc.YProtocol.AwarenessEntry;
import tools.jackson.databind.JsonNode;

/** y-websocket messages as y-protocols writes them (src/test/resources/doc/yjs.json), read and written by the server. */
class YProtocolTest {

    private static JsonNode messages() throws Exception {
        return fixture().get("messages");
    }

    @Test
    void readsTheSyncMessagesYProtocolsWrites() throws Exception {
        JsonNode m = messages();
        assertThat(YProtocol.read(bytes(m.at("/syncStep1/bytes")))).isInstanceOfSatisfying(YProtocol.SyncStep1.class,
                s -> assertThat(s.stateVector()).isEqualTo(bytes(m.at("/syncStep1/payload"))));
        assertThat(YProtocol.read(bytes(m.at("/syncStep2/bytes")))).isInstanceOfSatisfying(YProtocol.SyncStep2.class,
                s -> assertThat(s.update()).isEqualTo(bytes(m.at("/syncStep2/payload"))));
        assertThat(YProtocol.read(bytes(m.at("/update/bytes")))).isInstanceOfSatisfying(YProtocol.Update.class,
                s -> assertThat(s.update()).isEqualTo(bytes(m.at("/update/payload"))));
        assertThat(YProtocol.read(bytes(m.at("/queryAwareness/bytes")))).isInstanceOf(YProtocol.QueryAwareness.class);
    }

    @Test
    void readsAwarenessEntries() throws Exception {
        JsonNode m = messages();
        for (String name : List.of("awareness", "awarenessRemoved")) {
            List<AwarenessEntry> want = new ArrayList<>();
            for (JsonNode e : m.at("/" + name + "/entries")) want.add(new AwarenessEntry(e.get("client").asLong(), e.get("clock").asLong(), e.get("state").asString()));
            assertThat(YProtocol.read(bytes(m.at("/" + name + "/bytes")))).as(name).isEqualTo(new YProtocol.Awareness(want));
        }
    }

    @Test
    void writesWhatYProtocolsWrites() throws Exception {
        JsonNode m = messages();
        Map<Long, Long> sv = new LinkedHashMap<>();
        for (var e : m.at("/serverSyncStep1/stateVector").properties()) sv.put(Long.parseLong(e.getKey()), e.getValue().asLong());
        assertThat(YProtocol.syncStep1(sv)).isEqualTo(bytes(m.at("/serverSyncStep1/bytes")));
        assertThat(YProtocol.update(bytes(m.at("/update/payload")))).isEqualTo(bytes(m.at("/update/bytes")));
        assertThat(YProtocol.syncStep2(bytes(m.at("/syncStep2/payload")))).isEqualTo(bytes(m.at("/syncStep2/bytes")));
        assertThat(YProtocol.permissionDenied(m.at("/permissionDenied/reason").asString())).isEqualTo(bytes(m.at("/permissionDenied/bytes")));
        var awareness = (YProtocol.Awareness) YProtocol.read(bytes(m.at("/awareness/bytes")));
        assertThat(YProtocol.awareness(awareness.entries())).isEqualTo(bytes(m.at("/awareness/bytes")));
    }

    @Test
    void readsAStateVector() throws Exception {
        JsonNode m = messages();
        byte[] frame = bytes(m.at("/serverSyncStep1/bytes"));
        var step1 = (YProtocol.SyncStep1) YProtocol.read(frame);
        assertThat(YProtocol.stateVector(step1.stateVector())).containsExactlyInAnyOrderEntriesOf(
                Map.of(3L, 7L, 4294967295L, 300L, 101L, 1L));
    }

    @Test
    void ourOwnMessagesRoundTrip() {
        var compact = new YProtocol.Compact(42, new byte[] {0, 0}, new byte[] {0});
        assertThat(YProtocol.read(YProtocol.compact(compact))).isEqualTo(compact);
        var readable = new YProtocol.Readable(7, "{\"doc\":{\"type\":\"doc\"}}");
        assertThat(YProtocol.read(YProtocol.readable(readable))).isEqualTo(readable);
        assertThat(YProtocol.read(new byte[] {107, 2, 5, (byte) 0x80, 1})).as("as web/src/doc/protocol.ts writes it")
                .isEqualTo(new YProtocol.Mentions(List.of(5L, 128L)));
        assertThat(YProtocol.read(YProtocol.mentions(List.of(5L, 128L)))).isEqualTo(new YProtocol.Mentions(List.of(5L, 128L)));
    }

    @Test
    void mentionsNameAtMostAThousandPeopleByRealIds() {
        assertThatThrownBy(() -> YProtocol.read(new byte[] {107, 1, 0})).as("user id 0").isInstanceOf(YFormatException.class);
        byte[] many = YProtocol.mentions(java.util.stream.LongStream.rangeClosed(1, 1001).boxed().toList());
        assertThatThrownBy(() -> YProtocol.read(many)).isInstanceOf(YFormatException.class);
    }

    @Test
    void aFrameMayCarrySeveralMessages() throws Exception {
        JsonNode m = messages();
        byte[] update = bytes(m.at("/update/payload"));
        List<byte[]> frames = YProtocol.frames(List.of(YProtocol.syncStep2(update), YProtocol.update(update), YProtocol.update(update)), 1 << 20);
        assertThat(frames).hasSize(1);
        assertThat(YProtocol.readAll(frames.get(0))).hasSize(3);
        assertThat(YProtocol.frames(List.of(YProtocol.update(update), YProtocol.update(update)), YProtocol.update(update).length)).hasSize(2);
    }

    @Test
    void refusesWhatIsNotOneMessage() {
        assertThatThrownBy(() -> YProtocol.read(new byte[0])).isInstanceOf(YFormatException.class);
        assertThatThrownBy(() -> YProtocol.read(new byte[] {0, 9, 0})).as("an unknown sync step").isInstanceOf(YFormatException.class);
        assertThatThrownBy(() -> YProtocol.read(new byte[] {77})).as("an unknown message").isInstanceOf(YFormatException.class);
        assertThatThrownBy(() -> YProtocol.read(new byte[] {3, 0})).as("a byte after the message").isInstanceOf(YFormatException.class);
        assertThatThrownBy(() -> YProtocol.read(new byte[] {0, 2, 5, 1})).as("an update longer than the frame").isInstanceOf(YFormatException.class);
    }
}
