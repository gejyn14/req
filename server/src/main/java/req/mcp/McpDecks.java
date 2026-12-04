package req.mcp;

import static req.mcp.McpTools.obj;

import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.springframework.stereotype.Component;
import req.auth.UserPrincipal;
import req.deck.DeckService;
import req.mcp.McpTools.ToolError;
import req.project.BizView;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The 기획서 tools of AI 연결: the PPT and Excel files of a project, one version's slides as text with where each text box
 * stands, one slide's picture, and one sheet's cells. Read-only; the AI writes the 요청 and 명세 it finds with create_item.
 */
@Component
class McpDecks {

    /** Slides one read_deck returns at most; the rest come with {@code from}. */
    static final int SLIDES_PER_READ = 20;
    /** Rows with something in them one read_sheet returns at most. */
    static final int ROWS_PER_READ = 200;

    private final DeckService decks;
    private final JsonMapper json;

    McpDecks(DeckService decks, JsonMapper json) {
        this.decks = decks;
        this.json = json;
    }

    List<Map<String, Object>> list(long projectId, Long bizId, Long goalId, Map<Long, BizView> biz) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (DeckService.DeckSummary d : decks.list(projectId, goalId)) {
            if (bizId != null && d.bizId() != bizId) continue;
            BizView b = biz.get(d.bizId());
            boolean excel = d.kind().equals(DeckService.XLSX);
            out.add(obj("deckId", d.id(), "title", d.title(), "kind", excel ? "엑셀" : "PPT",
                    "biz", b == null ? obj("id", d.bizId()) : obj("id", b.id(), "code", b.code(), "name", b.name()),
                    "goal", d.goal() == null ? null : obj("code", d.goal().code(), "name", d.goal().name()),
                    "version", d.version(), excel ? "sheets" : "slides", d.slides(), "fileName", d.fileName(), "uploadedBy", d.uploadedBy(),
                    "uploadedAt", d.uploadedAt().toString()));
        }
        return out;
    }

    Map<String, Object> read(UserPrincipal u, long deckId, Integer version, int from) {
        DeckService.DeckView d = decks.view(u, deckId, version);
        var out = new LinkedHashMap<String, Object>();
        out.put("deck", deckInfo(d));
        if (d.kind().equals(DeckService.XLSX)) {
            out.put("sheets", d.sheets().stream().map(McpDecks::sheetInfo).toList());
            out.put("next", "엑셀 기획서입니다. 시트는 read_sheet로 읽습니다.");
            return out;
        }
        List<DeckService.SlideText> all = decks.texts(deckId, d.shown());
        List<Map<String, Object>> slides = new ArrayList<>();
        for (DeckService.SlideText s : all) {
            if (s.no() < from || slides.size() >= SLIDES_PER_READ) continue;
            var m = new LinkedHashMap<String, Object>();
            m.put("no", s.no());
            m.put("title", s.title());
            if (s.hidden()) m.put("hidden", true);
            m.put("text", s.body());
            if (!s.notes().isEmpty()) m.put("notes", s.notes());
            m.put("boxes", json.readTree(s.boxes()));
            m.put("picture", s.state().equals("READY") ? "get_slide_image로 봅니다" : s.state().equals("FAILED") ? "그리지 못했습니다" : "그리는 중입니다");
            slides.add(m);
        }
        out.put("slides", slides);
        int last = slides.isEmpty() ? from - 1 : (int) slides.getLast().get("no");
        if (all.stream().anyMatch(s -> s.no() > last)) out.put("nextFrom", last + 1);
        return out;
    }

    /** {@code sheet}: its number or name, null for the first. {@code from}: the first row, 1-based. */
    Map<String, Object> sheet(UserPrincipal u, long deckId, Integer version, String sheet, int from) {
        DeckService.DeckView d = decks.view(u, deckId, version);
        if (!d.kind().equals(DeckService.XLSX)) throw new ToolError("PPT 기획서입니다. read_deck으로 읽습니다.");
        DeckService.SheetView sh = d.sheets().stream()
                .filter(s -> sheet == null ? s.no() == 1 : String.valueOf(s.no()).equals(sheet.strip()) || s.name().equals(sheet.strip()))
                .findFirst()
                .orElseThrow(() -> new ToolError("'" + sheet + "' 시트가 없습니다. 있는 시트: "
                        + String.join(", ", d.sheets().stream().map(s -> s.no() + " " + s.name()).toList())));
        JsonNode grid = json.readTree(decks.grid(deckId, d.shown(), sh.no()));

        TreeMap<Integer, TreeMap<Integer, JsonNode>> rows = new TreeMap<>();
        for (JsonNode c : grid.path("cells")) {
            int r = c.path("r").asInt() + 1;
            if (r >= from && (c.hasNonNull("f") || c.hasNonNull("n") || !c.path("v").asString().isEmpty())) {
                rows.computeIfAbsent(r, k -> new TreeMap<>()).put(c.path("c").asInt(), c);
            }
        }
        StringBuilder text = new StringBuilder("행");
        for (int c = 0; c < sh.cols(); c++) text.append('\t').append(column(c));
        var formulas = new LinkedHashMap<String, String>();
        var notes = new LinkedHashMap<String, String>();
        int last = from - 1;
        int count = 0;
        for (var row : rows.entrySet()) {
            if (count++ == ROWS_PER_READ) break;
            last = row.getKey();
            text.append('\n').append(row.getKey());
            int at = 0;
            for (var cell : row.getValue().entrySet()) {
                for (; at <= cell.getKey(); at++) text.append('\t');
                JsonNode c = cell.getValue();
                text.append(c.path("v").asString().replace("\t", " ").replace("\r\n", "\\n").replace("\n", "\\n"));
                String address = column(cell.getKey()) + row.getKey();
                if (c.hasNonNull("f")) formulas.put(address, "=" + c.path("f").asString());
                if (c.hasNonNull("n")) notes.put(address, c.path("n").asString());
            }
        }
        int end = last;
        var out = new LinkedHashMap<String, Object>();
        out.put("deck", deckInfo(d));
        out.put("sheet", sheetInfo(sh));
        out.put("text", text.toString());
        if (!formulas.isEmpty()) out.put("formulas", formulas);
        if (!notes.isEmpty()) out.put("notes", notes);
        List<String> merges = new ArrayList<>();
        for (JsonNode m : grid.path("merges")) {
            int r1 = m.path(0).asInt() + 1;
            int r2 = m.path(2).asInt() + 1;
            if (r2 >= from && r1 <= end) merges.add(column(m.path(1).asInt()) + r1 + ":" + column(m.path(3).asInt()) + r2);
        }
        if (!merges.isEmpty()) out.put("merges", merges);
        List<Integer> hiddenRows = new ArrayList<>();
        grid.path("hiddenRows").forEach(r -> hiddenRows.add(r.asInt() + 1));
        if (!hiddenRows.isEmpty()) out.put("hiddenRows", hiddenRows);
        List<String> hiddenCols = new ArrayList<>();
        grid.path("hiddenCols").forEach(c -> hiddenCols.add(column(c.asInt())));
        if (!hiddenCols.isEmpty()) out.put("hiddenColumns", hiddenCols);
        if (rows.higherKey(end) != null) out.put("nextFrom", end + 1);
        return out;
    }

    private static Map<String, Object> deckInfo(DeckService.DeckView d) {
        boolean excel = d.kind().equals(DeckService.XLSX);
        var m = new LinkedHashMap<String, Object>();
        m.put("deckId", d.id());
        m.put("title", d.title());
        m.put("kind", excel ? "엑셀" : "PPT");
        m.put("bizId", d.bizId());
        if (d.goal() != null) m.put("goal", obj("code", d.goal().code(), "name", d.goal().name()));
        m.put("version", d.shown());
        m.put("versions", d.versions().stream().map(v -> obj("version", v.version(), "fileName", v.fileName(), excel ? "sheets" : "slides", v.slides(),
                "uploadedBy", v.uploadedBy(), "uploadedAt", v.uploadedAt().toString())).toList());
        if (!excel) m.put("slideSize", obj("width", d.width(), "height", d.height(), "unit", "pt"));
        return m;
    }

    private static Map<String, Object> sheetInfo(DeckService.SheetView s) {
        var m = new LinkedHashMap<String, Object>();
        m.put("no", s.no());
        m.put("name", s.name());
        m.put("rows", s.rows());
        m.put("columns", s.cols());
        if (s.hidden()) m.put("hidden", true);
        if (s.truncated()) m.put("truncated", "시트가 커서 " + s.rows() + "행 " + column(s.cols() - 1) + "열까지만 읽었습니다. 나머지는 원본 파일에 있습니다.");
        return m;
    }

    /** 0 is A, 26 is AA. */
    static String column(int c) {
        StringBuilder b = new StringBuilder();
        for (int n = c + 1; n > 0; n = (n - 1) / 26) b.insert(0, (char) ('A' + (n - 1) % 26));
        return b.toString();
    }

    McpTools.Image image(long deckId, Integer version, int no) {
        int v = decks.versionOf(deckId, version);
        var path = decks.image(deckId, v, no, false)
                .orElseThrow(() -> new ToolError(no + "번 슬라이드의 그림이 아직 없습니다. 그리는 중이면 잠시 뒤 다시 하세요."));
        try {
            return new McpTools.Image(Files.readAllBytes(path), "image/png", "기획서 " + deckId + " " + v + "판 " + no + "번 슬라이드");
        } catch (IOException e) {
            throw new ToolError("슬라이드 그림을 읽지 못했습니다.");
        }
    }
}
