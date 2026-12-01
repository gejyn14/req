package req.mcp;

import static req.mcp.McpTools.obj;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;
import req.auth.UserPrincipal;
import req.comment.CommentService;
import req.comment.CommentView;
import req.comment.ThreadView;
import req.mcp.McpTools.ToolError;
import req.owner.OwnerPage;
import req.owner.OwnerService;
import req.screen.ScreenDiff;
import req.screen.ScreenHtmlService;
import req.screen.ScreenPinService;

/**
 * The screen tools of AI 연결: a 화면's HTML by version with its pins, 명세, 요청 and comments; a new version written by the
 * AI; pins placed by CSS selector; the diff of two versions. Through the services the screen page calls, as the token's user.
 */
@Component
class McpScreens {

    /** The most of one file's text one read returns; the rest comes with {@code offset}. */
    static final int SOURCE_CHARS = 40_000;
    static final int BODY_CHARS = 1_000;
    static final int MAX_VERSIONS = 20;
    static final int MAX_DIFF_CHARS = 40_000;

    private static final DateTimeFormatter SEOUL = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(ZoneId.of("Asia/Seoul"));

    private final ScreenHtmlService html;
    private final ScreenPinService pins;
    private final OwnerService owners;
    private final CommentService comments;
    private final McpReads reads;

    McpScreens(ScreenHtmlService html, ScreenPinService pins, OwnerService owners, CommentService comments, McpReads reads) {
        this.html = html;
        this.pins = pins;
        this.owners = owners;
        this.comments = comments;
        this.reads = reads;
    }

    /** The screen as its page shows it, and one file of one version as text from {@code offset}. */
    Map<String, Object> read(UserPrincipal u, String baseUrl, McpReads.Place place, Integer version, String path, int offset, boolean source) {
        long id = place.id();
        OwnerPage page = owners.page(place.projectId(), id);
        var out = new LinkedHashMap<String, Object>();
        out.put("screen", obj("id", id, "code", page.owner().code(), "name", page.owner().name() == null ? "" : page.owner().name(),
                "status", page.owner().status(), "url", baseUrl + "/items/" + id));
        ScreenHtmlService.Versions vs = html.list(u, id);
        out.put("youMayUpload", vs.canUpload());
        out.put("versions", vs.versions().stream().limit(MAX_VERSIONS).map(v -> obj("version", v.version(), "entry", v.entry(), "pages", v.pages(),
                "by", v.uploadedBy(), "at", time(v.uploadedAt()), "files", v.files())).toList());

        List<ScreenPinService.Pin> all = pins.pins(id);
        Map<Long, ThreadView> threads = new HashMap<>();
        List<ThreadView> onScreen = comments.forItem(id);
        for (ThreadView t : onScreen) threads.put(t.id(), t);
        Map<Long, String> names = reads.names(onScreen.stream().flatMap(t -> t.comments().stream()).map(CommentView::authorId).distinct().toList());
        Map<Long, Integer> pinOfThread = new HashMap<>();
        List<Object> pinRows = new ArrayList<>();
        for (int i = 0; i < all.size(); i++) {
            ScreenPinService.Pin p = all.get(i);
            var m = new LinkedHashMap<String, Object>();
            m.put("no", i + 1);
            m.put("pinId", p.id());
            m.put("version", p.version());
            m.put("page", p.page());
            if (p.selector() != null) m.put("selector", p.selector());
            if (p.itemId() != null) {
                m.put("item", obj("id", p.itemId(), "type", p.itemType(), "kind", label(p.itemType()), "code", p.code(),
                        "name", p.name() == null ? "" : p.name(), "status", p.status()));
            } else if (p.threadId() != null) {
                pinOfThread.put(p.threadId(), i + 1);
                ThreadView t = threads.get(p.threadId());
                m.put("comment", obj("threadId", p.threadId(), "resolved", t != null && t.resolvedAt() != null,
                        "first", t == null || t.comments().isEmpty() ? "" : said(t.comments().getFirst(), names)));
            }
            pinRows.add(m);
        }
        out.put("pins", pinRows);
        out.put("specs", page.specs().stream().map(s -> spec(s, page)).toList());
        if (!page.others().isEmpty()) out.put("otherSpecs", page.others().stream().map(s -> spec(s, page)).toList());
        out.put("requests", page.requests().stream().map(r -> obj("id", r.id(), "code", r.code(), "name", r.name() == null ? "" : r.name(),
                "status", r.status(), "part", partCode(page, r.partId()))).toList());
        if (!page.uses().isEmpty()) out.put("uses", page.uses().stream().map(x -> obj("id", x.id(), "type", x.type().name(), "code", x.code(),
                "name", x.name() == null ? "" : x.name())).toList());
        if (!page.parts().isEmpty()) out.put("parts", page.parts().stream().map(x -> obj("id", x.id(), "code", x.code(), "name", x.name())).toList());
        out.put("openComments", onScreen.stream().filter(t -> t.resolvedAt() == null).map(t -> {
            var m = new LinkedHashMap<String, Object>();
            m.put("threadId", t.id());
            if (pinOfThread.containsKey(t.id())) m.put("pinNo", pinOfThread.get(t.id()));
            if (t.field() != null) m.put("field", t.field());
            m.put("comments", t.comments().stream().filter(c -> !c.deleted()).map(c -> said(c, names)).toList());
            return m;
        }).toList());

        if (vs.versions().isEmpty()) {
            out.put("note", "아직 올린 HTML이 없습니다. upload_screen_html로 첫 판을 올리세요.");
            return out;
        }
        int v = version != null ? version : vs.versions().getFirst().version();
        var shown = new LinkedHashMap<String, Object>();
        shown.put("version", v);
        List<ScreenHtmlService.FileInfo> files = html.files(id, v);
        shown.put("files", files.stream().map(f -> obj("path", f.path(), "type", f.contentType(), "size", f.size())).toList());
        if (source) {
            String entry = vs.versions().stream().filter(x -> x.version() == v).findFirst().map(ScreenHtmlService.Version::entry).orElse("");
            String p = path == null ? entry : path;
            ScreenHtmlService.FileInfo f = files.stream().filter(x -> x.path().equals(p)).findFirst()
                    .orElseThrow(() -> new ToolError(v + "판에 없는 파일입니다: " + p + ". files에서 고르세요."));
            if (!f.contentType().startsWith("text/") && !f.contentType().equals("application/json") && !f.contentType().equals("image/svg+xml")) {
                throw new ToolError(p + "는 글이 아닌 파일(" + f.contentType() + ")이라 읽을 수 없습니다.");
            }
            String text = new String(html.read(id, v, p).orElseThrow(() -> new ToolError("파일을 읽지 못했습니다: " + p)), StandardCharsets.UTF_8);
            int from = Math.min(Math.max(0, offset), text.length());
            int to = Math.min(text.length(), from + SOURCE_CHARS);
            shown.put("path", p);
            shown.put("chars", text.length());
            shown.put("offset", from);
            if (to < text.length()) {
                shown.put("nextOffset", to);
                shown.put("note", "파일이 길어 " + from + "~" + to + "자만 보냅니다. offset=" + to + "로 이어서 읽으세요.");
            }
            shown.put("source", text.substring(from, to));
        }
        out.put("shown", shown);
        return out;
    }

    /** The name one page given alone is saved under: the newest version's first page, so its pins stay on it. */
    String pageName(UserPrincipal u, long screenId) {
        List<ScreenHtmlService.Version> vs = html.list(u, screenId).versions();
        return vs.isEmpty() ? "index.html" : vs.getFirst().entry();
    }

    /** A new version from the files written whole; the response names its number and the files left out. */
    Map<String, Object> upload(UserPrincipal u, String baseUrl, long screenId, Map<String, String> files) {
        ScreenHtmlService.Uploaded up = html.uploadTexts(u, screenId, files);
        var out = new LinkedHashMap<String, Object>();
        out.put("version", up.version().version());
        out.put("entry", up.version().entry());
        out.put("pages", up.version().pages());
        out.put("files", up.version().files());
        if (!up.skipped().isEmpty()) out.put("skipped", up.skipped());
        out.put("url", baseUrl + "/items/" + screenId);
        return out;
    }

    /** Pins a 요청 or 명세 ({@code itemId}), or a new comment ({@code comment}), on the element {@code selector} finds. */
    Map<String, Object> pin(UserPrincipal u, long screenId, Long itemId, String comment, Integer version, String page, String selector,
            Double fx, Double fy, double x, double y) {
        ScreenHtmlService.Versions vs = html.list(u, screenId);
        if (vs.versions().isEmpty()) throw new ToolError("이 화면에는 아직 HTML이 없습니다. upload_screen_html로 먼저 올리세요.");
        int v = version != null ? version : vs.versions().getFirst().version();
        String entry = vs.versions().stream().filter(z -> z.version() == v).findFirst().map(ScreenHtmlService.Version::entry)
                .orElseThrow(() -> new ToolError("화면 HTML의 " + v + "판이 없습니다."));
        var spot = new ScreenPinService.Spot(v, page == null ? entry : page, selector, fx == null ? 0.5 : fx, fy == null ? 0.5 : fy, x, y);
        ScreenPinService.Pin p;
        if (itemId != null) p = pins.placeItem(u, screenId, itemId, spot);
        else if (comment != null) p = pins.comment(u, screenId, spot, comment).pin();
        else throw new ToolError("꽂을 것을 넣으세요: 요청이나 명세는 targetId나 targetCode, 새 댓글은 comment.");
        List<ScreenPinService.Pin> all = pins.pins(screenId);
        int no = 0;
        for (int i = 0; i < all.size(); i++) if (all.get(i).id() == p.id()) no = i + 1;
        var out = new LinkedHashMap<String, Object>();
        out.put("pinId", p.id());
        out.put("no", no);
        out.put("version", p.version());
        out.put("page", p.page());
        if (p.selector() != null) out.put("selector", p.selector());
        if (p.itemId() != null) out.put("item", obj("id", p.itemId(), "code", p.code(), "name", p.name() == null ? "" : p.name()));
        if (p.threadId() != null) out.put("threadId", p.threadId());
        return out;
    }

    void unpin(UserPrincipal u, long pinId) {
        pins.remove(u, pinId);
    }

    /** The changes of one file between two versions, as {@code diff -u} writes them. */
    Map<String, Object> diff(long screenId, int from, int to, String path) {
        ScreenDiff.Result d = html.diff(screenId, from, to, path);
        var out = new LinkedHashMap<String, Object>();
        out.put("from", d.from());
        out.put("to", d.to());
        out.put("path", d.path());
        out.put("added", d.added());
        out.put("removed", d.removed());
        String text = d.unified();
        if (d.hunks().isEmpty()) out.put("note", "두 판의 이 파일은 같습니다.");
        else out.put("diff", McpTools.cut(text, MAX_DIFF_CHARS));
        return out;
    }

    private static Map<String, Object> spec(OwnerPage.Spec s, OwnerPage page) {
        var m = new LinkedHashMap<String, Object>();
        m.put("id", s.id());
        m.put("code", s.code());
        if (s.alias() != null) m.put("alias", s.alias());
        m.put("name", s.name() == null ? "" : s.name());
        m.put("status", s.status());
        String part = partCode(page, s.partId());
        if (part != null) m.put("part", part);
        if (s.ownerCode() != null && s.ownerItemId() != null && s.ownerItemId() != page.owner().id()) m.put("belongsTo", s.ownerCode());
        return m;
    }

    private static String partCode(OwnerPage page, Long partId) {
        if (partId == null) return null;
        return page.parts().stream().filter(x -> x.id() == partId).findFirst().map(OwnerPage.Part::code).orElse(null);
    }

    private static String label(String type) {
        return switch (type == null ? "" : type) {
            case "BIZ_REQ" -> "요청";
            case "BA_REQ" -> "명세";
            default -> type;
        };
    }

    private static String said(CommentView c, Map<Long, String> names) {
        return names.getOrDefault(c.authorId(), "") + " (" + time(c.createdAt()) + "): " + (c.deleted() || c.body() == null ? "(삭제됨)"
                : McpTools.cut(c.body(), BODY_CHARS));
    }

    private static String time(Instant at) {
        return at == null ? null : SEOUL.format(at);
    }
}
