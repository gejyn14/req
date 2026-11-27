package req.sync;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.security.Principal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketExtension;
import org.springframework.web.socket.WebSocketMessage;
import org.springframework.web.socket.WebSocketSession;
import req.inbox.InboxChangedEvent;
import req.item.BatchResult;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.item.ItemService;
import req.item.ItemsChangedEvent;
import req.link.LinkView;
import req.link.LinksChangedEvent;
import req.meta.ItemType;
import req.meta.LinkType;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class ListHubUnitTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final ListKey SCREENS = new ListKey(1, ItemType.SCREEN, null);

    private final List<ListHub> hubs = new ArrayList<>();

    @AfterEach
    void stopHubs() {
        hubs.forEach(ListHub::stop);
    }

    private ListHub hub(int sendTimeLimitMs, int queueLimit) {
        ListHub hub = new ListHub(new SyncMessages(JSON), null, sendTimeLimitMs, queueLimit);
        hubs.add(hub);
        return hub;
    }

    private static Outbound connect(ListHub hub, FakeSession s, ListKey... keys) {
        Outbound out = hub.open(s, 7, "http-" + s.getId(), hub::remove);
        for (ListKey k : keys) assertThat(hub.subscribe(out, k)).isTrue();
        return out;
    }

    private static TextMessage text(int n) {
        return new TextMessage("{\"t\":\"n\",\"n\":" + n + "}");
    }

    @Test
    void stalledSessionTerminatedOthersStillFast() throws Exception {
        ListHub hub = hub(200, 1000);
        FakeSession stalled = new FakeSession("stalled", true);
        FakeSession healthy = new FakeSession("healthy", false);
        connect(hub, stalled, SCREENS);
        connect(hub, healthy, SCREENS);

        long start = System.nanoTime();
        hub.publish(List.of(SCREENS), text(1));
        assertThat(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start)).as("publish only enqueues").isLessThan(50);
        assertThat(healthy.sent.poll(300, TimeUnit.MILLISECONDS)).isNotNull();

        hub.publish(List.of(SCREENS), text(2)); // the stalled socket's send is still blocked
        assertThat(healthy.sent.poll(300, TimeUnit.MILLISECONDS)).isNotNull();

        assertThat(stalled.closed.await(1, TimeUnit.SECONDS)).as("stalled socket closed").isTrue();
        assertThat(stalled.closeStatus).isEqualTo(CloseStatus.SESSION_NOT_RELIABLE);
        assertThat(hub.subscriberCount(SCREENS)).isEqualTo(1);

        hub.publish(List.of(SCREENS), text(3));
        assertThat(healthy.sent.poll(300, TimeUnit.MILLISECONDS)).isNotNull();
    }

    @Test
    void fullQueueTerminatesAtOnce() throws Exception {
        ListHub hub = hub(60_000, 5);
        FakeSession stalled = new FakeSession("stalled", true);
        FakeSession healthy = new FakeSession("healthy", false);
        connect(hub, stalled, SCREENS);
        connect(hub, healthy, SCREENS);

        for (int i = 0; i < 8; i++) { // one in the stuck send, five queued, then overflow
            hub.publish(List.of(SCREENS), text(i));
            assertThat(json(healthy.sent.poll(1, TimeUnit.SECONDS)).path("n").asInt()).isEqualTo(i);
        }
        assertThat(stalled.closed.await(1, TimeUnit.SECONDS)).isTrue();
        assertThat(stalled.closeStatus).isEqualTo(CloseStatus.SESSION_NOT_RELIABLE);
        assertThat(hub.subscriberCount(SCREENS)).isEqualTo(1);
    }

    @Test
    void eachSessionGetsTheSameInstanceInOrder() throws Exception {
        ListHub hub = hub(5000, 1000);
        FakeSession a = new FakeSession("a", false);
        FakeSession b = new FakeSession("b", false);
        connect(hub, a, SCREENS);
        connect(hub, b, SCREENS, new ListKey(1, ItemType.PROGRAM, null));
        var published = new ArrayList<TextMessage>();
        for (int i = 0; i < 200; i++) {
            TextMessage m = text(i);
            published.add(m);
            hub.publish(List.of(SCREENS, new ListKey(1, ItemType.PROGRAM, null)), m); // b is on both lists: one copy
        }
        for (TextMessage m : published) {
            assertThat(a.sent.poll(1, TimeUnit.SECONDS)).isSameAs(m);
            assertThat(b.sent.poll(1, TimeUnit.SECONDS)).isSameAs(m);
        }
        assertThat(b.sent.poll(100, TimeUnit.MILLISECONDS)).isNull();
    }

    @Test
    void childItemsRouteToAllChildrenAndTheirParentsList() throws Exception {
        ListHub hub = hub(5000, 1000);
        FakeSession all = new FakeSession("all", false);
        FakeSession ofTen = new FakeSession("ofTen", false);
        FakeSession ofEleven = new FakeSession("ofEleven", false);
        FakeSession parents = new FakeSession("parents", false);
        connect(hub, all, new ListKey(1, ItemType.SCREEN_IO, null));
        connect(hub, ofTen, new ListKey(1, ItemType.SCREEN_IO, 10L));
        connect(hub, ofEleven, new ListKey(1, ItemType.SCREEN_IO, 11L));
        connect(hub, parents, SCREENS);

        UUID batch = UUID.randomUUID();
        hub.onItems(new ItemsChangedEvent(1, 7, new BatchResult(batch, List.of(item(100, ItemType.SCREEN_IO, 10L)),
                List.of(item(101, ItemType.SCREEN_IO, 10L)), List.of(), List.of())));

        JsonNode toAll = json(all.sent.poll(1, TimeUnit.SECONDS));
        assertThat(toAll.path("t").asString()).isEqualTo("items");
        assertThat(toAll.path("parent").isNull()).isTrue();
        assertThat(toAll.path("by").asLong()).isEqualTo(7);
        assertThat(toAll.path("batchId").asString()).isEqualTo(batch.toString());
        assertThat(toAll.path("items").get(0).path("id").asLong()).isEqualTo(100);
        assertThat(toAll.path("deleted").get(0).asLong()).isEqualTo(101);
        assertThat(json(ofTen.sent.poll(1, TimeUnit.SECONDS)).path("parent").asLong()).isEqualTo(10);
        assertThat(ofEleven.sent.poll(100, TimeUnit.MILLISECONDS)).isNull();
        assertThat(parents.sent.poll(10, TimeUnit.MILLISECONDS)).isNull();
    }

    @Test
    void moreThan500InOneListSendsReload() throws Exception {
        ListHub hub = hub(5000, 1000);
        FakeSession s = new FakeSession("s", false);
        connect(hub, s, SCREENS);
        var five00 = new ArrayList<ItemDto>();
        for (int i = 0; i < 500; i++) five00.add(item(i, ItemType.SCREEN, null));
        hub.onItems(new ItemsChangedEvent(1, 7, new BatchResult(UUID.randomUUID(), five00, List.of(), List.of(), List.of())));
        assertThat(json(s.sent.poll(1, TimeUnit.SECONDS)).path("t").asString()).isEqualTo("items");

        hub.onItems(new ItemsChangedEvent(1, 7, new BatchResult(UUID.randomUUID(), five00, List.of(item(999, ItemType.SCREEN, null)),
                List.of(), List.of())));
        JsonNode reload = json(s.sent.poll(1, TimeUnit.SECONDS));
        assertThat(reload.path("t").asString()).isEqualTo("reload");
        assertThat(reload.path("type").asString()).isEqualTo("SCREEN");
    }

    @Test
    void closedSessionLeavesEveryList() throws Exception {
        ListHub hub = hub(5000, 1000);
        FakeSession s = new FakeSession("s", false);
        Outbound out = connect(hub, s, SCREENS, new ListKey(1, ItemType.PROGRAM, null));
        out.closed();
        assertThat(hub.subscriberCount(SCREENS)).isZero();
        assertThat(hub.subscribe(out, SCREENS)).isFalse();
        hub.publish(List.of(SCREENS), text(1));
        assertThat(s.sent.poll(100, TimeUnit.MILLISECONDS)).isNull();
    }

    @Test
    void twoSubscribersOfOneListOnOneSocketLeaveOneAtATime() throws Exception {
        ListHub hub = hub(5000, 1000);
        FakeSession s = new FakeSession("s", false);
        Outbound out = connect(hub, s, SCREENS, SCREENS);

        assertThat(hub.unsubscribe(out, SCREENS)).as("the other subscriber still listens").isFalse();
        assertThat(hub.isSubscribed(out, SCREENS)).isTrue();
        hub.publish(List.of(SCREENS), text(1));
        assertThat(json(s.sent.poll(1, TimeUnit.SECONDS)).path("n").asInt()).isEqualTo(1);

        assertThat(hub.unsubscribe(out, SCREENS)).as("the last one leaves the list").isTrue();
        assertThat(hub.isSubscribed(out, SCREENS)).isFalse();
        assertThat(hub.subscriberCount(SCREENS)).isZero();
        hub.publish(List.of(SCREENS), text(2));
        assertThat(s.sent.poll(100, TimeUnit.MILLISECONDS)).isNull();
        assertThat(hub.unsubscribe(out, SCREENS)).as("one too many changes nothing").isFalse();
    }

    @Test
    void anInboxPushReachesEverySocketOfItsUserAndNoOther() throws Exception {
        ListHub hub = hub(5000, 1000);
        FakeSession first = new FakeSession("first", false);
        FakeSession second = new FakeSession("second", false);
        FakeSession someoneElse = new FakeSession("else", false);
        FakeSession closed = new FakeSession("closed", false);
        hub.open(first, 7, "http-1", hub::remove);
        hub.open(second, 7, "http-2", hub::remove);
        hub.open(someoneElse, 8, "http-3", hub::remove);
        hub.open(closed, 7, "http-4", hub::remove).closed();

        hub.onInbox(new InboxChangedEvent(1, Map.of(7L, 3, 9L, 1), Map.of()));
        for (FakeSession s : List.of(first, second)) {
            JsonNode m = json(s.sent.poll(1, TimeUnit.SECONDS));
            assertThat(m.path("t").asString()).isEqualTo("inbox");
            assertThat(m.path("project").asLong()).isEqualTo(1);
            assertThat(m.path("unread").asInt()).isEqualTo(3);
        }
        assertThat(someoneElse.sent.poll(100, TimeUnit.MILLISECONDS)).isNull();
        assertThat(closed.sent.poll(100, TimeUnit.MILLISECONDS)).isNull();
    }

    @Test
    void aPasteOf200ChildLinkCellsReadsTheChildrensParentsOnce() throws Exception {
        ItemService items = org.mockito.Mockito.mock(ItemService.class);
        List<Long> ids = java.util.stream.LongStream.rangeClosed(1, 200).boxed().toList();
        org.mockito.Mockito.when(items.get(org.mockito.ArgumentMatchers.<java.util.Collection<Long>>any()))
                .thenReturn(ids.stream().map(id -> item(id, ItemType.SCREEN_IO, 900L)).toList());
        ListHub hub = new ListHub(new SyncMessages(JSON), items, 1000, 100);
        hubs.add(hub);
        FakeSession watcher = new FakeSession("w", false);
        connect(hub, watcher, new ListKey(1, ItemType.SCREEN_IO, 900L));
        List<ItemLabel> ends = new ArrayList<>(ids.stream().map(id -> new ItemLabel(id, ItemType.SCREEN_IO, "C" + id, null)).toList());
        ends.add(new ItemLabel(1000, ItemType.BA_REQ, "REQ-B-1", null));
        List<LinkView> added = ids.stream().map(id -> new LinkView(5000 + id, LinkType.REQ_ITEM, 1000, id, Map.of())).toList();

        hub.onLinks(new LinksChangedEvent(1, added, List.of(), ends));

        assertThat(json(watcher.sent.poll(1, TimeUnit.SECONDS)).path("t").asString()).isEqualTo("links");
        org.mockito.Mockito.verify(items, org.mockito.Mockito.times(1)).get(org.mockito.ArgumentMatchers.<java.util.Collection<Long>>any());
        org.mockito.Mockito.verify(items, org.mockito.Mockito.never()).get(org.mockito.ArgumentMatchers.anyLong());
    }

    private static JsonNode json(WebSocketMessage<?> m) {
        assertThat(m).isNotNull();
        return JSON.readTree(((TextMessage) m).getPayload());
    }

    private static ItemDto item(long id, ItemType type, Long parentId) {
        return new ItemDto(id, type, "C" + id, "이름", null, null, null, null, null, parentId, "a0", Map.of(), 1, 7, 7, Instant.EPOCH);
    }

    /** A socket that records what it is sent; a stalled one blocks in sendMessage until it is closed. */
    static final class FakeSession implements WebSocketSession {
        final String id;
        final boolean stall;
        final BlockingQueue<WebSocketMessage<?>> sent = new LinkedBlockingQueue<>();
        final CountDownLatch closed = new CountDownLatch(1);
        final Map<String, Object> attributes = new ConcurrentHashMap<>();
        volatile CloseStatus closeStatus;

        FakeSession(String id, boolean stall) {
            this.id = id;
            this.stall = stall;
        }

        @Override
        public void sendMessage(WebSocketMessage<?> message) throws IOException {
            if (stall) {
                try {
                    closed.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                throw new IOException("closed while sending");
            }
            sent.add(message);
        }

        @Override
        public void close(CloseStatus status) {
            closeStatus = status;
            closed.countDown();
        }

        @Override
        public void close() {
            close(CloseStatus.NORMAL);
        }

        @Override
        public boolean isOpen() {
            return closed.getCount() > 0;
        }

        @Override
        public String getId() {
            return id;
        }

        @Override
        public URI getUri() {
            return null;
        }

        @Override
        public HttpHeaders getHandshakeHeaders() {
            return new HttpHeaders();
        }

        @Override
        public Map<String, Object> getAttributes() {
            return attributes;
        }

        @Override
        public Principal getPrincipal() {
            return null;
        }

        @Override
        public InetSocketAddress getLocalAddress() {
            return null;
        }

        @Override
        public InetSocketAddress getRemoteAddress() {
            return null;
        }

        @Override
        public String getAcceptedProtocol() {
            return null;
        }

        @Override
        public void setTextMessageSizeLimit(int messageSizeLimit) {}

        @Override
        public int getTextMessageSizeLimit() {
            return 0;
        }

        @Override
        public void setBinaryMessageSizeLimit(int messageSizeLimit) {}

        @Override
        public int getBinaryMessageSizeLimit() {
            return 0;
        }

        @Override
        public List<WebSocketExtension> getExtensions() {
            return List.of();
        }
    }
}
