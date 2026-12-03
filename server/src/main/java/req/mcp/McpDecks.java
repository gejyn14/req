package req.mcp;

import static req.mcp.McpTools.obj;

import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;
import req.auth.UserPrincipal;
import req.deck.DeckService;
import req.mcp.McpTools.ToolError;
import req.project.BizView;
import tools.jackson.databind.json.JsonMapper;

/**
 * The 기획서 tools of AI 연결: the PPT files of a project, one version's slides as text with where each text box stands,
 * and one slide's picture. Read-only; the AI writes the 요청 and 명세 it finds with create_item.
 */
@Component
class McpDecks {

    /** Slides one read_deck returns at most; the rest come with {@code from}. */
    static final int SLIDES_PER_READ = 20;

    private final DeckService decks;
    private final JsonMapper json;

    McpDecks(DeckService decks, JsonMapper json) {
        this.decks = decks;
        this.json = json;
    }

    List<Map<String, Object>> list(long projectId, Long bizId, Map<Long, BizView> biz) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (DeckService.DeckSummary d : decks.list(projectId)) {
            if (bizId != null && d.bizId() != bizId) continue;
            BizView b = biz.get(d.bizId());
            out.add(obj("deckId", d.id(), "title", d.title(), "biz", b == null ? obj("id", d.bizId()) : obj("id", b.id(), "code", b.code(), "name", b.name()),
                    "version", d.version(), "slides", d.slides(), "fileName", d.fileName(), "uploadedBy", d.uploadedBy(),
                    "uploadedAt", d.uploadedAt().toString()));
        }
        return out;
    }

    Map<String, Object> read(UserPrincipal u, long deckId, Integer version, int from) {
        DeckService.DeckView d = decks.view(u, deckId, version);
        List<DeckService.SlideText> all = decks.texts(deckId, d.shown());
        var out = new LinkedHashMap<String, Object>();
        out.put("deck", obj("deckId", d.id(), "title", d.title(), "bizId", d.bizId(), "version", d.shown(),
                "versions", d.versions().stream().map(v -> obj("version", v.version(), "fileName", v.fileName(), "slides", v.slides(),
                        "uploadedBy", v.uploadedBy(), "uploadedAt", v.uploadedAt().toString())).toList(),
                "slideSize", obj("width", d.width(), "height", d.height(), "unit", "pt")));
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
