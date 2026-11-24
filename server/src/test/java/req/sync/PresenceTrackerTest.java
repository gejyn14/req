package req.sync;

import static org.assertj.core.api.Assertions.assertThat;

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

        JsonNode last = null;
        for (WebSocketMessage<?> m; (m = watcherSocket.sent.poll(500, TimeUnit.MILLISECONDS)) != null; ) {
            last = JSON.readTree(((TextMessage) m).getPayload());
        }
        assertThat(last).as("a presence flush").isNotNull();
        assertThat(last.path("users").isEmpty()).as("users in the last presence: %s", last.path("users")).isTrue();

        presence.refresh(SCREENS); // nothing is left to resend
        assertThat(watcherSocket.sent.poll(300, TimeUnit.MILLISECONDS)).isNull();
    }
}
