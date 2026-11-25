package req.sync;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketMessage;
import req.meta.ItemType;
import req.sync.ListHubUnitTest.FakeSession;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class PresenceTrackerTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final ListKey SCREENS = new ListKey(1, ItemType.SCREEN, null);

    private final SyncMessages messages = new SyncMessages(JSON);
    private final ListHub hub = new ListHub(messages, null, 5000, 1000);
    private final PresenceTracker presence = new PresenceTracker(hub, messages);

    @AfterEach
    void stop() {
        presence.stop();
        hub.stop();
    }

    @Test
    void socketClosingInsideFocusLeavesNoGhost() throws Exception {
        FakeSession watcherSocket = new FakeSession("watcher", false);
        Outbound watcher = hub.open(watcherSocket, 8, "http-watcher", hub::remove);
        assertThat(hub.subscribe(watcher, SCREENS)).isTrue();
        Outbound closing = hub.open(new FakeSession("closing", false), 7, "http-closing", o -> {
            hub.remove(o);
            presence.remove(o);
        });
        assertThat(hub.subscribe(closing, SCREENS)).isTrue();

        presence.beforeFocusStored = closing::closed; // the close's cleanup runs after the list is recorded, before the focus is
        presence.focus(closing, SCREENS, 7, "김민준", 100L, "name");

        PresenceView shown = new PresenceView();
        for (WebSocketMessage<?> m; (m = watcherSocket.sent.poll(500, TimeUnit.MILLISECONDS)) != null; ) {
            shown.apply(JSON.readTree(((TextMessage) m).getPayload()));
        }
        assertThat(shown.users().isEmpty()).as("users the watcher is shown: %s", shown.users()).isTrue();

        presence.refresh(watcher, SCREENS); // subscribing again: the whole list, without the closed socket's user
        WebSocketMessage<?> again = watcherSocket.sent.poll(500, TimeUnit.MILLISECONDS);
        assertThat(again).isNotNull();
        JsonNode all = JSON.readTree(((TextMessage) again).getPayload());
        assertThat(all.has("users")).as("resent: %s", all).isTrue();
        assertThat(all.path("users").isEmpty()).as("resent: %s", all).isTrue();
    }

    /** Every presence message the socket got until none came for {@code quietMs}. */
    private static List<TextMessage> drain(FakeSession socket, long quietMs) throws InterruptedException {
        List<TextMessage> out = new ArrayList<>();
        for (WebSocketMessage<?> m; (m = socket.sent.poll(quietMs, TimeUnit.MILLISECONDS)) != null; ) out.add((TextMessage) m);
        return out;
    }

    @Test
    void aMoveReachesEveryViewerAsThatMoveAloneWhateverTheListHolds() throws Exception {
        List<FakeSession> sockets = new ArrayList<>();
        List<Outbound> outs = new ArrayList<>();
        for (int i = 1; i <= 500; i++) {
            FakeSession s = new FakeSession("s" + i, false);
            Outbound out = hub.open(s, i, "http-" + i, hub::remove);
            assertThat(hub.subscribe(out, SCREENS)).isTrue();
            sockets.add(s);
            outs.add(out);
        }
        for (int i = 1; i <= 500; i++) presence.focus(outs.get(i - 1), SCREENS, i, "부하 load" + i, null, null); // 500 viewers
        for (FakeSession s : sockets) drain(s, s == sockets.getFirst() ? 400 : 0); // once one is quiet, all are

        presence.focus(outs.getFirst(), SCREENS, 1, "부하 load1", 5L, "fields.menu_path");

        for (FakeSession s : sockets) {
            List<TextMessage> got = drain(s, s == sockets.getFirst() ? 400 : 0);
            assertThat(got).as("presence messages to %s", s.id).hasSize(1);
            byte[] bytes = got.getFirst().asBytes();
            assertThat(bytes.length).as("bytes of the one move, to %s", s.id).isLessThan(200);
            JsonNode m = JSON.readTree(new String(bytes, StandardCharsets.UTF_8));
            assertThat(m.has("users")).as("the whole list was sent: %s", m).isFalse();
            assertThat(m.path("moved").size()).isEqualTo(1);
            assertThat(m.path("moved").get(0).path("id").asLong()).isEqualTo(1);
            assertThat(m.path("moved").get(0).path("item").asLong()).isEqualTo(5);
            assertThat(m.path("moved").get(0).path("field").asString()).isEqualTo("fields.menu_path");
            assertThat(m.path("joined").isEmpty()).isTrue();
            assertThat(m.path("left").isEmpty()).isTrue();
        }
    }

    @Test
    void aUserJoinsWithNameAndColorAndLeavesByIdAlone() throws Exception {
        FakeSession watcherSocket = new FakeSession("watcher", false);
        Outbound watcher = hub.open(watcherSocket, 8, "http-watcher", hub::remove);
        assertThat(hub.subscribe(watcher, SCREENS)).isTrue();
        Outbound other = hub.open(new FakeSession("other", false), 7, "http-other", o -> {
            hub.remove(o);
            presence.remove(o);
        });
        assertThat(hub.subscribe(other, SCREENS)).isTrue();

        presence.focus(other, SCREENS, 7, "김민준", 100L, "name");
        List<TextMessage> joined = drain(watcherSocket, 400);
        assertThat(joined).hasSize(1);
        JsonNode j = JSON.readTree(joined.getFirst().getPayload());
        assertThat(j.has("users")).isFalse();
        assertThat(j.path("joined").size()).isEqualTo(1);
        JsonNode u = j.path("joined").get(0);
        assertThat(u.path("id").asLong()).isEqualTo(7);
        assertThat(u.path("name").asString()).isEqualTo("김민준");
        assertThat(u.path("color").asString()).isEqualTo(PresenceTracker.color(7));
        assertThat(u.path("item").asLong()).isEqualTo(100);
        assertThat(u.path("field").asString()).isEqualTo("name");

        other.closed();
        List<TextMessage> left = drain(watcherSocket, 400);
        assertThat(left).hasSize(1);
        JsonNode l = JSON.readTree(left.getFirst().getPayload());
        assertThat(l.has("users")).isFalse();
        assertThat(l.path("left").size()).isEqualTo(1);
        assertThat(l.path("left").get(0).asLong()).isEqualTo(7);
        assertThat(l.path("joined").isEmpty()).isTrue();
        assertThat(l.path("moved").isEmpty()).isTrue();
    }
}
