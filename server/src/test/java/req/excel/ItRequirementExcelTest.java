package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.item.ItemDto;
import req.link.LinkService;
import req.meta.ItemType;
import req.meta.LinkType;

/**
 * IT 요건 through Excel: a list exported from one project imports into another as the same items, fields, statuses and
 * links; and an import keeps the 확정 rule, so a 개발자's file cannot set it.
 */
class ItRequirementExcelTest extends ImportFixture {

    private static final List<String> COLUMNS = List.of("code", "name", "biz", "status", "fields.category", "fields.content", "fields.basis",
            "fields.priority", "link:REQ_ITEM:out", "link:GOAL_IT:in", "link:IT_BA:out");

    @Autowired XlsxExporter exporter;
    @Autowired LinkService links;

    @BeforeEach
    void setUp() {
        setUpProject();
    }

    /** The project's 업무 IT, 프로그램 PGM-1 and PGM-2, RFP 요구사항 GOAL-1 and BA 요구사항 REQ-B-1. */
    private Map<String, Long> ends() {
        biz("IT");
        Map<String, Long> out = new HashMap<>();
        out.put("PGM-1", create(ItemType.PROGRAM, Map.of("code", "PGM-1", "name", "잔고 조회", "biz", "IT")));
        out.put("PGM-2", create(ItemType.PROGRAM, Map.of("code", "PGM-2", "name", "거래 조회", "biz", "IT")));
        out.put("GOAL-1", create(ItemType.GOAL, Map.of("code", "GOAL-1", "name", "빠른 원장")));
        out.put("REQ-B-1", create(ItemType.BA_REQ, Map.of("code", "REQ-B-1", "name", "잔고 조회 개선", "biz", "IT")));
        return out;
    }

    private byte[] export(List<Long> ids) {
        var out = new ByteArrayOutputStream();
        try {
            exporter.write(out, new ExportSpec(project, ItemType.IT_REQ, ids, COLUMNS, Map.of()), admin);
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
        return out.toByteArray();
    }

    private ImportRequest request() {
        List<ColumnMap> mapping = new ArrayList<>();
        for (int i = 0; i < COLUMNS.size(); i++) mapping.add(map(i, COLUMNS.get(i)));
        return new ImportRequest(0, 1, 2, ItemType.IT_REQ, mapping, true, true, Map.of(), null, null);
    }

    private List<String> linked(long id) {
        List<String> out = new ArrayList<>();
        var set = links.forItem(id);
        for (var l : set.links()) {
            long other = l.fromId() == id ? l.toId() : l.fromId();
            set.ends().stream().filter(e -> e.id() == other).forEach(e -> out.add(l.type() + " " + e.code()));
        }
        return out.stream().sorted().toList();
    }

    @Test
    void aListExportedFromOneProjectImportsIntoAnotherAsTheSameItems() {
        Map<String, Long> a = ends();
        long it = create(ItemType.IT_REQ, Map.of("code", "REQ-IT-0001", "name", "조회 응답 2초 이내", "biz", "IT", "status", "확정",
                "fields.category", "성능", "fields.content", "첫 화면이 2초 안에 뜬다", "fields.basis", "신원장 성능 원칙 3",
                "fields.priority", "상"));
        long bare = create(ItemType.IT_REQ, Map.of("code", "REQ-IT-0002", "name", "공통 코드 캐시", "biz", "IT", "fields.category", "기타"));
        links.add(admin, LinkType.REQ_ITEM, it, a.get("PGM-1"), Map.of());
        links.add(admin, LinkType.REQ_ITEM, it, a.get("PGM-2"), Map.of());
        links.add(admin, LinkType.GOAL_IT, a.get("GOAL-1"), it, Map.of());
        links.add(admin, LinkType.IT_BA, it, a.get("REQ-B-1"), Map.of());
        byte[] file = export(List.of(it, bare));
        ItemDto was = items.get(it);

        project = projects.createProject("J" + UUID.randomUUID().toString().substring(0, 8), "가져오기 둘", null);
        ends();
        UUID up = upload(admin, ItemType.IT_REQ, file);
        ImportPreview p = imports.preview(admin, up, request());
        assertThat(actions(p)).containsExactly("CREATE", "CREATE");
        imports.commit(admin, up, request());

        ItemDto now = byCode(ItemType.IT_REQ, "REQ-IT-0001");
        assertThat(now.name()).isEqualTo(was.name());
        assertThat(now.status()).isEqualTo("확정");
        assertThat(now.bizId()).isEqualTo(biz("IT"));
        assertThat(now.fields()).containsEntry("category", "성능").containsEntry("basis", "신원장 성능 원칙 3").containsEntry("priority", "상");
        assertThat(((Map<?, ?>) now.fields().get("content")).get("text")).isEqualTo("첫 화면이 2초 안에 뜬다");
        assertThat(linked(now.id())).containsExactly("GOAL_IT GOAL-1", "IT_BA REQ-B-1", "REQ_ITEM PGM-1", "REQ_ITEM PGM-2");
        assertThat(byCode(ItemType.IT_REQ, "REQ-IT-0002").fields()).containsEntry("category", "기타");
        assertThat(byCode(ItemType.IT_REQ, "REQ-IT-0002").status()).isEqualTo("작성중");
    }

    @Test
    void aDevelopersFileCannotSet확정() {
        biz("IT");
        UserPrincipal dev = member(Role.DEV, "IT");
        long it = create(ItemType.IT_REQ, Map.of("code", "REQ-IT-0001", "name", "조회 응답 2초 이내", "biz", "IT", "status", "검토중"));
        byte[] file = xlsx(row("요건ID", "요건명", "상태"), row("REQ-IT-0001", "조회 응답 2초 이내", "확정"), row("REQ-IT-0009", "새 요건", "확정"));
        ImportRequest r = new ImportRequest(0, 1, 2, ItemType.IT_REQ, List.of(map(0, "code"), map(1, "name"), map(2, "status")), true, true,
                Map.of("biz", biz("IT")), null, null);

        UUID up = upload(dev, ItemType.IT_REQ, file);
        ImportPreview p = imports.preview(dev, up, r);
        assertThat(rowAt(p, 2).action()).isEqualTo("ERROR");
        assertThat(rowAt(p, 2).errors()).extracting(ImportPreview.Error::message).containsExactly("확정은 그 업무의 BA나 관리자가 정합니다.");
        assertThat(rowAt(p, 3).action()).as("added all the same, at 작성중").isEqualTo("CREATE");
        assertThat(rowAt(p, 3).errors()).extracting(ImportPreview.Error::message).containsExactly("확정은 그 업무의 BA나 관리자가 정합니다.");
        imports.commit(dev, up, r);

        assertThat(items.get(it).status()).isEqualTo("검토중");
        assertThat(byCode(ItemType.IT_REQ, "REQ-IT-0009").status()).as("added at 작성중").isEqualTo("작성중");
    }

    @Test
    void aDevelopersFileCannotChangeA확정ItRequirement() {
        biz("IT");
        UserPrincipal dev = member(Role.DEV, "IT");
        long it = create(ItemType.IT_REQ, Map.of("code", "REQ-IT-0001", "name", "조회 응답 2초 이내", "biz", "IT", "status", "확정"));
        byte[] file = xlsx(row("요건ID", "요건명"), row("REQ-IT-0001", "조회 응답 3초 이내"));
        ImportRequest r = new ImportRequest(0, 1, 2, ItemType.IT_REQ, List.of(map(0, "code"), map(1, "name")), true, true,
                Map.of("biz", biz("IT")), null, null);

        UUID up = upload(dev, ItemType.IT_REQ, file);
        ImportPreview p = imports.preview(dev, up, r);
        assertThat(rowAt(p, 2).action()).isEqualTo("ERROR");
        assertThat(rowAt(p, 2).errors()).extracting(ImportPreview.Error::message).containsExactly("확정된 IT 요건은 그 업무의 BA나 관리자만 고칩니다.");
        imports.commit(dev, up, r);
        assertThat(items.get(it).name()).isEqualTo("조회 응답 2초 이내");
    }
}
