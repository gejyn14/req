package req.doc;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.Lane;
import req.change.LaneHandler;
import req.change.RecordingLanes;
import req.doc.YProtocol.Ack;
import req.doc.YProtocol.Readable;
import req.doc.YProtocol.Synced;
import req.item.Batch;
import req.item.FieldEdit;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.matrix.Gap;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestDocWs;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * 프로세스명세서 in a project of its own: a BA 요구사항 names it, it describes a 프로그램 dev owns, and its content is its
 * co-edited document.
 */
class ProcessSpecTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(5);
    private static JsonNode compaction;

    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired ApplicationContext context;

    private final List<TestDocWs> sockets = new ArrayList<>();
    private UserPrincipal admin;
    private long p;
    private String biz;
    private long ba;
    private long process;
    private long program;

    @BeforeAll
    static void fixtures() throws Exception {
        compaction = YUpdateTest.fixture().path("compaction");
    }

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        biz = "P" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        jdbc.sql("""
                insert into biz (project_id, code, name, sort_key)
                values (?, ?, ?, lpad((select count(*) + 1 from biz where project_id = ?)::text, 8, '0'))""")
                .param(p).param(biz).param(biz).param(p).update();
        ba = create(ItemType.BA_REQ, "주문 접수 개선", Map.of("fields.content", "주문 접수를 한 화면에서 끝낸다"));
        process = create(ItemType.PROCESS, "주문 접수 처리", Map.of());
        program = create(ItemType.PROGRAM, "주문 접수 프로그램", Map.of("fields.program_type", "온라인", "fields.description", "접수"));
        links.add(admin, LinkType.REQ_ITEM, ba, process, Map.of());
        links.add(admin, LinkType.DESCRIBES, process, program, Map.of());
        drain();
    }

    @AfterEach
    void closeSockets() {
        sockets.forEach(TestDocWs::close);
    }

    private long create(ItemType type, String name, Map<String, Object> fields) {
        Map<String, Object> values = new HashMap<>(fields);
        values.put("name", name);
        values.put("biz", biz);
        var r = items.apply(admin, p, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private void drain() {
        LaneHandler impact = context.getBeansOfType(LaneHandler.class).values().stream().filter(h -> h.lane() == Lane.IMPACT).findFirst()
                .orElseThrow();
        RecordingLanes.with(context, impact).drainNow();
    }

    private TestDocWs open(TestSession s, long item) {
        TestDocWs ws = s.docWs(item);
        sockets.add(ws);
        return ws;
    }

    /** A writer of the 업무 opens the document, writes one update and sends the readable copy of it. */
    private void write(long item, String text) {
        TestDocWs ws = open(user(Role.BA, biz), item);
        ws.poll(Synced.class, WAIT);
        ws.send(YProtocol.update(YUpdateTest.bytes(compaction.path("log").get(0))));
        long seq = ws.poll(Ack.class, WAIT).seq();
        ws.send(YProtocol.readable(new Readable(seq, "{\"doc\":{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\""
                + text + "\"}]}]}}")));
        ws.send(YProtocol.update(YUpdateTest.bytes(compaction.path("log").get(1))));
        ws.poll(Ack.class, WAIT); // the socket's messages go in order: the readable copy before it is stored
    }

    private int flags(long item) {
        return admin().get("/api/items/" + item + "/impact-count").json().path("count").asInt();
    }

    private List<Long> gap(Gap g) {
        for (JsonNode l : admin().get("/api/projects/" + p + "/trace-matrix").json().path("gaps")) {
            if (l.path("gap").asString().equals(g.name())) return l.path("ids").valueStream().map(JsonNode::asLong).toList();
        }
        throw new AssertionError("no gap " + g);
    }

    @Test
    void itsDocumentIsWhereSearchFindsIt() {
        String word = "재고확인" + UUID.randomUUID().toString().substring(0, 6);
        write(process, "접수 뒤 " + word + " 단계를 거친다");

        JsonNode hits = admin().get("/api/projects/" + p + "/documents/search?q=" + URLEncoder.encode(word, StandardCharsets.UTF_8)).json();
        assertThat(hits).hasSize(1);
        assertThat(hits.get(0).path("item").path("id").asLong()).isEqualTo(process);
        assertThat(hits.get(0).path("item").path("type").asString()).isEqualTo("PROCESS");
        assertThat(hits.get(0).path("snippet").asString()).contains(word);
        JsonNode top = admin().get("/api/projects/" + p + "/search?documents=true&q=" + URLEncoder.encode(word, StandardCharsets.UTF_8)).json();
        assertThat(top.path("documents").valueStream().map(h -> h.path("item").path("id").asLong()).toList()).containsExactly(process);
    }

    @Test
    void anEmptyDocumentIsUndocumentedUntilItSaysSomething() {
        assertThat(gap(Gap.UNDOCUMENTED)).contains(process).doesNotContain(program);
        assertThat(admin().get("/api/projects/" + p + "/status/gaps/UNDOCUMENTED?type=PROCESS").json().path("ids").valueStream()
                .map(JsonNode::asLong).toList()).contains(process);

        write(process, "주문을 받아 재고를 확인한다");

        assertThat(gap(Gap.UNDOCUMENTED)).doesNotContain(process);
    }

    @Test
    void aChangeOfItsFieldsOrItsDocumentFlagsTheProgramsItDescribesButNotTheReverse() {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(process, "fields.summary", "접수부터 확인까지")), List.of(),
                List.of(), List.of())).rejected()).isEmpty();
        drain();
        assertThat(flags(program)).isEqualTo(1);
        admin().post("/api/items/" + program + "/impact/ack", Map.of());
        assertThat(flags(program)).isZero();

        write(process, "주문을 받아 재고를 확인한다");
        drain();
        assertThat(flags(program)).as("a changed document is a changed 프로세스명세서").isEqualTo(1);
        assertThat(admin().get("/api/items/" + program + "/flow").json().path("impact").path("reasons").get(0).path("summary").asString())
                .as("D1: what it did, by B1's comparison").isEqualTo("문서: 블록 1개 바뀜");

        clock.advance(Duration.ofSeconds(1));
        long newProgram = create(ItemType.PROGRAM, "신규 접수 프로그램", Map.of("origin", "NEW"));
        links.add(admin, LinkType.DESCRIBES, process, newProgram, Map.of());
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(newProgram, "name", "신규 접수 프로그램 2")), List.of(),
                List.of(), List.of())).rejected()).isEmpty();
        drain();
        assertThat(flags(process)).as("a 프로그램 change does not flag its 프로세스명세서").isZero();
    }
}
