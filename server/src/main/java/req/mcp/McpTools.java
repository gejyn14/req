package req.mcp;

import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collection;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.stereotype.Component;
import req.auth.UserPrincipal;
import req.comment.CommentService;
import req.comment.CommentView;
import req.comment.ThreadView;
import req.common.ApiException;
import req.doc.DocService;
import req.flow.Action;
import req.flow.FlowView;
import req.flow.WorkflowService;
import req.impact.ImpactView;
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.item.HistoryEntry;
import req.item.HistoryService;
import req.item.ItemDto;
import req.item.ItemService;
import req.item.NewItem;
import req.item.Rejection;
import req.link.ItemRef;
import req.link.LinkService;
import req.link.LinkSet;
import req.link.LinkView;
import req.link.Trace;
import req.link.TraceNode;
import req.link.TraceService;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.BizView;
import req.project.ProjectService;
import req.project.ProjectView;
import req.project.SystemView;
import req.search.SearchResult;
import req.search.SearchService;
import req.spec.DevSpec;
import req.spec.DevSpecService;
import req.template.FieldDef;
import req.template.FieldValueException;
import req.template.ResolvedTemplate;
import req.template.RichText;
import req.template.TemplateService;
import tools.jackson.databind.json.JsonMapper;

/**
 * The tools of AI 연결 (MCP). Each one does what a screen does, through the service that screen calls, as the token's
 * user: permission checks, value rules, 필수 칸 and status rules, history, notifications and the live lists all apply
 * unchanged. A write that changes an item's cells checks the {@code version} the AI read under the item's row lock
 * first, so it never overwrites a change it has not seen, and records its history rows with the cause {@value #CAUSE}
 * (이력 shows them as made through AI). A refusal comes back as a tool result with {@code isError} and the Korean
 * message the screen shows. Results are compact JSON, paged or cut with a note so a client's context is not flooded.
 */
@Component
public class McpTools {

    /** The history cause of a batch an AI sent (web: HistoryTab shows it). */
    public static final String CAUSE = "MCP";
    /** The most text one result carries. */
    static final int MAX_RESULT = 60_000;
    static final int FIELD_CHARS = 4_000;
    static final int LIST_CHARS = 300;
    static final int DOC_CHARS = 30_000;
    static final int MAX_CHILDREN = 200;
    static final int MAX_TRACE = 300;
    static final int HISTORY_ROWS = 30;

    private static final DateTimeFormatter SEOUL = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(ZoneId.of("Asia/Seoul"));

    static final String INSTRUCTIONS = """
            req is the company's requirements tool. A project holds items of sixteen types: RFP 요구사항 (GOAL), 현업 요구사항 (BIZ_REQ, \
            written by the business), BA 요구사항 (BA_REQ, refined by a BA), IT 요건 (IT_REQ), and 산출물 (deliverables) such as \
            엔터티, 화면 (SCREEN), 프로세스명세서, 프로그램 (PROGRAM), 인터페이스, 테이블 (TABLE), 단위테스트 케이스, 업무 규칙 (RULE), some with child rows \
            (화면 IO 항목, 모듈 IO 항목, 컬럼, 속성). Items belong to an 업무 (business area) and are joined by typed links (연결).
            You act as the person who made the token, with exactly their permissions. A refused write comes back as a tool error \
            with the reason in Korean, as the screen would say it. Start with get_context, and call describe_type before writing a \
            type, to learn its field keys and 필수 칸. Writes that change an item take the `version` get_item returned.
            Rules the screens keep: the status of 현업/BA 요구사항 moves only by 진행 actions (change_status with `action`). A 산출물 \
            moves into 작성완료 only with every 필수 칸 filled, and out of it only with a `reason`. Every change is saved at once, \
            others see it live, and the item's 이력 records it as this person, marked as made through AI. Answer the person in \
            Korean, with item codes. get_item gives each item's address in req.
            The screens call 현업 요구사항 요청 and BA 요구사항 명세: say 요청 and 명세 to the person. A 명세 or 요청 belongs to (소속) \
            a 화면 or an 업무 규칙: create_item takes it as 소속 (its code). A 화면 carries interactive HTML, in versions (판), with \
            pins (핀) on its elements that hold its 요청, 명세 and comments: get_screen reads it all, upload_screen_html adds a \
            version, pin_on_screen pins, diff_screen_html compares two versions. 기획서 are the PPT and 엑셀 files people make of \
            screens, rules and 예외사항: list_decks, read_deck, get_slide_image and read_sheet read them, so you can draft 요청, \
            명세 and 업무 규칙 from them.""";

    public record Context(UserPrincipal user, String baseUrl) {}

    @FunctionalInterface
    private interface Handler {
        Object run(Context ctx, Args a);
    }

    private record Tool(String name, String title, String description, Map<String, Object> schema, boolean readOnly, boolean destructive,
            Handler handler) {}

    private final ItemService items;
    private final HistoryService history;
    private final TemplateService templates;
    private final ProjectService projects;
    private final SearchService search;
    private final DocService docs;
    private final LinkService links;
    private final TraceService traces;
    private final CommentService comments;
    private final DevSpecService specs;
    private final WorkflowService workflow;
    private final McpReads reads;
    private final McpScreens screens;
    private final McpDecks decks;
    private final JsonMapper json;
    private final Map<String, Tool> tools = new LinkedHashMap<>();

    McpTools(ItemService items, HistoryService history, TemplateService templates, ProjectService projects, SearchService search, DocService docs,
            LinkService links, TraceService traces, CommentService comments, DevSpecService specs, WorkflowService workflow, McpReads reads,
            McpScreens screens, McpDecks decks, JsonMapper json) {
        this.items = items;
        this.history = history;
        this.templates = templates;
        this.projects = projects;
        this.search = search;
        this.docs = docs;
        this.links = links;
        this.traces = traces;
        this.comments = comments;
        this.specs = specs;
        this.workflow = workflow;
        this.reads = reads;
        this.screens = screens;
        this.decks = decks;
        this.json = json;
        register();
    }

    // ---- the protocol's side

    List<Map<String, Object>> definitions() {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Tool t : tools.values()) {
            var d = new LinkedHashMap<String, Object>();
            d.put("name", t.name());
            d.put("title", t.title());
            d.put("description", t.description());
            d.put("inputSchema", t.schema());
            d.put("annotations", obj("title", t.title(), "readOnlyHint", t.readOnly(), "destructiveHint", t.destructive(),
                    "idempotentHint", t.readOnly(), "openWorldHint", false));
            out.add(d);
        }
        return out;
    }

    boolean has(String name) {
        return tools.containsKey(name);
    }

    /** The tool's result: its JSON as text, or the refusal's message with {@code isError}. */
    Map<String, Object> call(Context ctx, String name, Map<?, ?> args) {
        Tool t = tools.get(name);
        try {
            Object out = t.handler().run(ctx, new Args(args));
            if (out instanceof Image img) {
                return obj("content", List.of(obj("type", "text", "text", img.caption()),
                        obj("type", "image", "data", Base64.getEncoder().encodeToString(img.data()), "mimeType", img.mimeType())), "isError", false);
            }
            return result(out instanceof String s ? s : json.writeValueAsString(out), false);
        } catch (ToolError e) {
            return result(e.getMessage(), true);
        } catch (ApiException e) {
            return result(e.getMessage() + hint(e.code()) + "\n(" + e.code() + ")", true);
        } catch (FieldValueException e) {
            return result(e.getMessage(), true);
        }
    }

    private static Map<String, Object> result(String text, boolean error) {
        String body = text.length() <= MAX_RESULT ? text
                : text.substring(0, MAX_RESULT) + "\n…(결과가 길어 " + MAX_RESULT + "자에서 잘랐습니다. limit을 줄이거나 offset으로 나눠 읽으세요.)";
        var out = new LinkedHashMap<String, Object>();
        out.put("content", List.of(obj("type", "text", "text", body)));
        out.put("isError", error);
        return out;
    }

    private static String hint(String code) {
        return switch (code == null ? "" : code) {
            case "REASON_REQUIRED" -> " change_status의 reason에 사유를 넣어 다시 하세요.";
            case "BLANK_REQUIRED" -> " update_item으로 필수 칸을 먼저 채우세요.";
            case ItemService.STATUS_READ_ONLY -> " change_status의 action으로 진행하세요.";
            default -> "";
        };
    }

    /** A tool's picture, sent as an image with a line saying what it is. */
    record Image(byte[] data, String mimeType, String caption) {}

    /** A refusal the tool itself makes: bad arguments, a stale version, a rejected cell. */
    static final class ToolError extends RuntimeException {
        ToolError(String message) {
            super(message);
        }
    }

    // ---- the tools

    private void register() {
        add("get_context", "내 정보와 프로젝트", """
                Who you are in req and what the project holds: your name, role (역할) and assigned 업무, the projects, and for one \
                project its 업무 (business areas), 현행 시스템 and every item type with its statuses. Call this first. Tools that \
                take projectId use the first project when it is left out.""",
                schema(props(p("projectId", "integer", "Project id. The first project when left out."))), true, false, this::context);

        add("describe_type", "항목 유형의 칸", """
                The template of one item type: each field's key, label, value type, whether it is 필수 (needed for 작성완료 and \
                제출) and its choices, the core fields, the statuses, the link types it takes, and for 현업/BA 요구사항 the 진행 actions. \
                Call it before create_item or update_item. A 업무 may add or hide fields: pass bizId for that 업무's view.""",
                schema(props(type(), p("projectId", "integer", null), p("bizId", "integer", "A 업무's view of the template.")), "type"),
                true, false, this::describe);

        add("search", "검색", """
                Full-text search over live items (code, name, text fields), comments and co-edited documents, like req's search \
                box. A short code works: PGM-9 finds PGM-0009. Items come best first.""",
                schema(props(p("query", "string", "Text or code to find."), p("types", "array", "Only these item types.", obj("type", "string")),
                        p("limit", "integer", "Items to return, 1-100 (default 20)."), p("projectId", "integer", null)), "query"),
                true, false, this::search);

        add("list_items", "목록", """
                One page of the list (목록) of one item type, in the list's order, with its filters: 업무, 상태, 담당자, 내 것만, \
                구분 (현행/신규), 현행 시스템, the parent of a child list, and text contained in code, name or text fields. Returns \
                the total, the rows (id, code, name, status, 업무, 담당자) and the next offset. Name fields in `fields` to see \
                their values too (each cut to 300 characters).""",
                schema(props(type(), p("projectId", "integer", null), p("biz", "string", "업무 id, code or name."),
                        p("status", "array", "Statuses to keep.", obj("type", "string")), p("ownerId", "integer", "담당자 user id."),
                        p("mine", "boolean", "Only rows you own (담당자) or made: 내 것만."), p("origin", "string", "현행 or 신규."),
                        p("systemId", "integer", "현행 시스템 id."), p("parentId", "integer", "For a child type: one parent's rows."),
                        p("query", "string", "Text contained in code, name or text fields."),
                        p("fields", "array", "Field keys or labels whose values to add to each row.", obj("type", "string")),
                        p("offset", "integer", "Rows to skip (default 0)."), p("limit", "integer", "Rows to return, 1-200 (default 50).")), "type"),
                true, false, this::list);

        add("get_item", "항목 읽기", """
                One item as its detail page shows it: code, name, status, version, 업무, 담당자, every field of its template with \
                label and value (long text cut, with a note), its child rows (화면 IO 항목, 컬럼, …), its co-edited document as \
                markdown (프로세스명세서 and the other types with a document), open comments, open 영향확인 and, for 현업/BA \
                요구사항, the 진행 actions you may take now. `history: true` adds the latest changes (이력). Name the item by itemId, \
                or by code (with type when two types share it). Writes take the `version` returned here.""",
                schema(itemProps(p("history", "boolean", "Add the latest 30 changes."))), true, false, this::item);

        add("get_links", "연결", """
                The item's links (연결): each with its linkId, link type, its label from this item's side and the item at the \
                other end. `trace: true` adds 연결 보기: what leads to the item (upstream, such as 현업 요구사항 → BA 요구사항) and \
                what it leads to (downstream: 화면, 프로그램, 테이블, …), `depth` levels each way (default 2, at most 5).""",
                schema(itemProps(p("trace", "boolean", "Add the upstream and downstream trace."), p("depth", "integer", "Trace levels, 1-5."))),
                true, false, this::links);

        add("get_spec", "개발 명세", """
                개발 명세 of an item, usually a 화면, 프로그램 or 테이블: the item with its fields and child rows, the requirements \
                above it (ABOVE), what it is built with (BELOW) and what uses it (USED_BY), each with the links that reach it. Long \
                text is cut.""",
                schema(itemProps()), true, false, this::spec);

        add("get_comments", "댓글 읽기", """
                The comment threads (댓글) on an item: on its row, on one field, or on words of its document, each with its \
                comments, authors, times and whether it is resolved (해결). In a body @[이름](user:id) is a person and \
                #[코드 이름](item:id) an item.""",
                schema(itemProps(p("state", "string", "open, resolved or all (default all)."))), true, false, this::comments);

        add("create_item", "항목 만들기", """
                Creates one item, as 행 추가 on its list does. `values` is keyed by field: code, name, biz (업무 code or name), \
                system (현행 시스템 name), owner (담당자 login or name), 소속 (for a 요청 or 명세: the code of the 화면 or 업무 \
                규칙 it belongs to), 화면 요소 (a 화면 IO 항목 of that 화면, by code), or a template field by its key (describe_type) or \
                label. A blank code gets the automatic code. Without biz the item takes your first 업무. A child row (화면 IO 항목, \
                컬럼, …) needs parentId. 현업/BA 요구사항 start at 작성중. Permissions and value rules apply as on the screen: a \
                refused field comes back with its reason while the rest is saved.""",
                schema(props(type(), p("values", "object", "Field values by key or label."), p("parentId", "integer", "The parent of a child row."),
                        p("projectId", "integer", null)), "type", "values"),
                false, false, this::create);

        add("update_item", "항목 고치기", """
                Changes fields of one item, as editing its cells does. `values` as in create_item. null or "" clears a field. A \
                RICH_TEXT field takes plain text, a paragraph per line, which replaces its formatting and pictures. Pass the \
                `version` get_item returned: if anyone changed the item since, nothing is written. The status goes through \
                change_status.""",
                schema(itemProps(p("version", "integer", "The version get_item returned."), p("values", "object", "Field values by key or label.")),
                        "version", "values"),
                false, false, this::update);

        add("change_status", "상태 바꾸기", """
                Moves an item's status. 현업 요구사항 and BA 요구사항 move only by 진행 actions: pass `action`, one of SUBMIT \
                (제출), WITHDRAW (회수), START_ANALYSIS (분석 시작), REJECT (반려), RESUBMIT (재제출), REQUEST_CONFIRM (확인요청), \
                CANCEL_REQUEST (요청 취소), CONFIRM (확인), ASK_REVISION (보완요청), UNCONFIRM (확인 취소). get_item lists the ones \
                you may take now and why the others are refused. REJECT and ASK_REVISION need `reason`, posted as your comment. \
                For REQUEST_CONFIRM it is the note to the people asked. Every other type takes `status`, one of describe_type's \
                statuses: a 산출물 moves into 작성완료 only with every 필수 칸 filled, and out of 작성완료 only with a `reason`, \
                which becomes the row's comment. Pass the `version` get_item returned.""",
                schema(itemProps(p("version", "integer", "The version get_item returned."), p("status", "string", "The new status (types without 진행)."),
                        p("action", "string", "The 진행 action (현업/BA 요구사항)."), p("reason", "string", "Why, where a reason is asked."))),
                false, false, this::status);

        add("delete_item", "항목 삭제", """
                Moves an item, with its child rows, to the 휴지통 of its list, as 삭제 on the screen does. A person can restore it \
                there. Pass the `version` get_item returned.""",
                schema(itemProps(p("version", "integer", "The version get_item returned.")), "version"), false, true, this::delete);

        add("link_items", "연결 추가", """
                Links two items (연결 추가). linkType, from → to: %s. The two ends may come in either order. `attrs`: REQ_ITEM \
                takes {note} (연결 메모, up to 500 characters), USES {crud} (letters of C, R, U, D), ERD_REL {cardinality: 1:1, 1:N \
                or N:M, label}. You must be able to edit one of the two items.""".formatted(linkTypes()),
                schema(props(p("linkType", "string", "One of the link types above."), p("fromId", "integer", null), p("toId", "integer", null),
                        p("fromCode", "string", "Instead of fromId."), p("toCode", "string", "Instead of toId."),
                        p("attrs", "object", "The link's attributes."), p("projectId", "integer", "For codes.")), "linkType"),
                false, false, this::link);

        add("unlink_items", "연결 삭제", """
                Removes a link (연결 삭제) by the linkId get_links gave. A 현업 removes only the links they made.""",
                schema(props(p("linkId", "integer", null)), "linkId"), false, true, this::unlink);

        add("add_comment", "댓글 쓰기", """
                Posts a comment (댓글). Without threadId it starts a thread on the item's row, or on one field when `field` (key or \
                label) is given. With threadId it replies in that thread. `resolve: true` then marks the thread 해결. Write \
                @[이름](user:<id>) to call a person (they are notified) and #[코드 이름](item:<id>) to name an item.""",
                schema(itemProps(p("body", "string", "The comment, up to 10,000 characters."), p("field", "string", "A field to comment on."),
                        p("threadId", "integer", "Reply in this thread."), p("resolve", "boolean", "Mark the thread 해결 after posting.")), "body"),
                false, false, this::comment);

        add("get_screen", "화면 HTML 읽기", """
                A 화면 and its interactive HTML as its page shows them: the versions (판, newest first), the pins (핀) numbered as \
                the page numbers them, each with the CSS selector of the element it is on and the 요청, 명세 or comment it holds, the \
                화면's 명세 and the 요청 that came to it, its 화면 요소, the 프로세스 and 프로그램 it uses (`uses`, linked with link_items \
                USES from the 화면), the open comments, and the source of one file of one version \
                (default: the newest version's first page). A long file comes in parts: read on with offset = nextOffset. Use it to \
                write 명세 and 요청 from what the HTML does, or to write the next version from the 명세, 요청 and comments.""",
                schema(itemProps(p("version", "integer", "The version (판) to read. Default: the newest."),
                        p("path", "string", "A file of that version, from `files`. Default: its first page."),
                        p("offset", "integer", "Characters of the file to skip (nextOffset)."),
                        p("source", "boolean", "false: leave the file's source out (default true)."))), true, false, this::screen);

        add("upload_screen_html", "화면 HTML 올리기", """
                Adds a new version (판) of a 화면's HTML, as 파일 올리기 on its page does. `html`: one page, saved under the name \
                of the newest version's first page (index.html for a first version). `files`: several text files, each {path, \
                content} (HTML, CSS, JS, JSON, SVG). The shallowest index.html is shown first. Write every file whole. The page \
                runs sandboxed and loads nothing from outside, so keep its CSS and JS in its own files. Pins find their element by \
                CSS selector on a page of the same name in every version: keep the ids of the elements they are on. Earlier \
                versions stay. To make a new 화면 first, create_item with type SCREEN.""",
                schema(itemProps(p("html", "string", "One page's whole HTML."),
                        p("files", "array", "Several files, each {path, content}.", obj("type", "object")))), false, false, this::uploadScreen);

        add("pin_on_screen", "화면에 핀 꽂기", """
                Pins a 요청 or 명세 (targetId or targetCode), or a new comment (comment), on one element of a 화면's HTML, as 핀 \
                꽂기 on its page does. `selector`: a CSS selector that finds the element in the page (an #id is best, and get_screen \
                shows the source). fx, fy: where in the element, 0 to 1 (default its middle). version and page default to the \
                newest version's first page. A 요청 or 명세 already pinned on the 화면 moves to the new spot.""",
                schema(itemProps(p("selector", "string", "CSS selector of the element."), p("targetId", "integer", "The 요청 or 명세 to pin."),
                        p("targetCode", "string", "Instead of targetId."), p("comment", "string", "A new comment to pin instead."),
                        p("version", "integer", null), p("page", "string", null), p("fx", "number", null), p("fy", "number", null)), "selector"),
                false, false, this::pinScreen);

        add("unpin_screen", "화면 핀 빼기", """
                Takes a pin off a 화면 by the pinId get_screen gave. The 요청, 명세 or comment it held stays.""",
                schema(props(p("pinId", "integer", null)), "pinId"), false, true, this::unpinScreen);

        add("diff_screen_html", "화면 HTML 판 비교", """
                The changes of one file of a 화면's HTML between two versions (판), as diff -u writes them, with the counts of lines \
                added and removed. path defaults to the newer version's first page.""",
                schema(itemProps(p("from", "integer", "The older version."), p("to", "integer", "The newer version."),
                        p("path", "string", null)), "from", "to"), true, false, this::diffScreen);

        add("list_decks", "기획서 목록", """
                The 기획서 of a project: PPT and 엑셀 files people uploaded to a 업무, each in versions (판), newest upload first. \
                Each one with its deckId, kind (PPT or 엑셀), 업무, RFP 요구사항 when it has one, newest version, slide or sheet count \
                and file name.""",
                schema(props(p("projectId", "integer", null), p("biz", "string", "Only this 업무 (id, code or name)."),
                        p("goal", "string", "Only this RFP 요구사항's 기획서 (its code)."))), true, false, this::listDecks);

        add("read_deck", "기획서 읽기", """
                One version of a 기획서 (default the newest): each slide's title, text (top to bottom, tables as rows with cells \
                split by " | "), speaker notes, and its text boxes with where they stand (x, y, w, h in points from the top left \
                of a slide of slideSize). Up to 20 slides a read: read on with from = nextFrom. Look at a slide with \
                get_slide_image when its layout matters. Write the 요청 and 명세 you find with create_item, in the deck's 업무, \
                and tell the person they are drafts to review. For an 엑셀 기획서 it lists the sheets: read them with read_sheet.""",
                schema(props(p("deckId", "integer", null), p("version", "integer", "The version (판). Default: the newest."),
                        p("from", "integer", "The first slide to read (default 1).")), "deckId"), true, false, this::readDeck);

        add("get_slide_image", "슬라이드 그림", """
                One slide of a 기획서 as a PNG picture, 1920 pixels wide, as the 기획서 page shows it.""",
                schema(props(p("deckId", "integer", null), p("no", "integer", "The slide number, from 1."),
                        p("version", "integer", "The version (판). Default: the newest.")), "deckId", "no"), true, false, this::slideImage);

        add("read_sheet", "엑셀 시트 읽기", """
                One sheet of an 엑셀 기획서 (default the first sheet of the newest version), as 엑셀 shows its values. `text`: \
                tab-separated rows, the first naming the columns by letter, each other led by its row number. Empty rows are \
                left out and line breaks in a value are written \\n. `formulas` and `notes` give a cell's formula and its note by \
                address (B5), `merges` the merged ranges. Up to 200 rows a read: read on with from = nextFrom. Write the 업무 규칙, \
                명세 and 요청 you find with create_item, in the deck's 업무, and tell the person they are drafts to review.""",
                schema(props(p("deckId", "integer", null), p("sheet", "string", "The sheet's number (from 1) or name. Default: the first."),
                        p("version", "integer", "The version (판). Default: the newest."), p("from", "integer", "The first row to read (default 1).")),
                        "deckId"), true, false, this::readSheet);
    }

    private void add(String name, String title, String description, Map<String, Object> schema, boolean readOnly, boolean destructive, Handler h) {
        tools.put(name, new Tool(name, title, description.strip(), schema, readOnly, destructive, h));
    }

    // ---- reads

    private Object context(Context ctx, Args a) {
        List<ProjectView> all = projects.projects();
        long p = project(a);
        ProjectView project = all.stream().filter(v -> v.id() == p).findFirst().orElseThrow();
        List<BizView> biz = projects.biz(p);
        UserPrincipal u = ctx.user();
        var me = new LinkedHashMap<String, Object>();
        me.put("id", u.id());
        me.put("login", u.login());
        me.put("name", u.displayName());
        me.put("role", u.role().name());
        me.put("roleLabel", u.role().label());
        me.put("biz", biz.stream().filter(b -> u.bizIds().contains(b.id())).map(McpTools::biz).toList());
        var proj = new LinkedHashMap<String, Object>();
        proj.put("id", project.id());
        proj.put("code", project.code());
        proj.put("name", project.name());
        proj.put("biz", biz.stream().filter(BizView::active).map(McpTools::biz).toList());
        proj.put("systems", projects.systems(p).stream().map(s -> obj("id", s.id(), "name", s.name())).toList());
        List<Object> types = new ArrayList<>();
        for (ItemType t : ItemType.values()) {
            ResolvedTemplate tpl = templates.resolve(p, t, null);
            var m = new LinkedHashMap<String, Object>();
            m.put("type", t.name());
            m.put("label", t.label());
            if (t == ItemType.BIZ_REQ) m.put("shownAs", "요청");
            if (t == ItemType.BA_REQ) m.put("shownAs", "명세");
            m.put("kind", kind(t));
            if (t.parent() != null) m.put("parent", t.parent().name());
            if (t.child() != null) m.put("child", t.child().name());
            if (!tpl.statuses().isEmpty()) m.put("statuses", tpl.statuses());
            if (tpl.document()) m.put("document", true);
            if (t.hasWorkflow()) m.put("movesBy", "진행 actions (change_status action)");
            if (project.hiddenTypes().contains(t.name())) m.put("hiddenFromMenu", true);
            types.add(m);
        }
        proj.put("types", types);
        var out = new LinkedHashMap<String, Object>();
        out.put("me", me);
        out.put("projects", all.stream().map(v -> obj("id", v.id(), "code", v.code(), "name", v.name())).toList());
        out.put("project", proj);
        out.put("appUrl", ctx.baseUrl());
        return out;
    }

    private Object describe(Context ctx, Args a) {
        long p = project(a);
        ItemType t = itemType(a.str("type"));
        ResolvedTemplate tpl = templates.resolve(p, t, a.optLong("bizId"));
        var out = new LinkedHashMap<String, Object>();
        out.put("type", t.name());
        out.put("label", t.label());
        out.put("kind", kind(t));
        if (t.parent() != null) out.put("parent", t.parent().name() + " (create_item parentId)");
        if (t.child() != null) out.put("child", t.child().name());
        if (!tpl.statuses().isEmpty()) out.put("statuses", tpl.statuses());
        if (t.done() != null) out.put("done", t.done() + ": every required field must be filled to move into it, and leaving it needs a reason");
        if (t.signOff() != null) out.put("signOff", t.signOff() + ": only a BA of the item's 업무 or an admin moves into or out of it");
        if (tpl.document()) out.put("document", "co-edited document, read with get_item and written on the 문서 tab");
        List<Object> core = new ArrayList<>();
        core.add(obj("key", "code", "label", "코드", "note", "blank: automatic"));
        core.add(obj("key", "name", "label", "이름"));
        if (t.kind() != ItemType.Kind.CHILD) {
            core.add(obj("key", "biz", "label", "업무", "note", "업무 code or name"));
            core.add(obj("key", "system", "label", "현행 시스템", "note", "현행 시스템 name"));
            core.add(obj("key", "owner", "label", "담당자", "note", "logins or names, comma-separated, every 담당자 at once"));
        }
        if (t == ItemType.BIZ_REQ || t == ItemType.BA_REQ) {
            core.add(obj("key", "소속", "label", "소속", "note", "code of the 화면 or 업무 규칙 it belongs to"));
            core.add(obj("key", "화면 요소", "label", "화면 요소", "note", "code of a 화면 IO 항목 of that 화면"));
        }
        out.put("core", core);
        List<Object> fields = new ArrayList<>();
        for (FieldDef f : tpl.fields()) {
            var m = new LinkedHashMap<String, Object>();
            m.put("key", f.key());
            m.put("label", f.label());
            m.put("type", f.type().name());
            if (f.required()) m.put("required", true);
            if (f.options().get("choices") instanceof List<?> c) m.put("choices", c);
            if (f.options().get("refType") != null) m.put("refType", f.options().get("refType") + " (give its code)");
            if (f.bizId() != null) m.put("onlyInBiz", f.bizId());
            if (f.help() != null) m.put("help", f.help());
            fields.add(m);
        }
        out.put("fields", fields);
        List<Object> linkTypes = new ArrayList<>();
        for (LinkType l : LinkType.values()) {
            Set<String> to = new LinkedHashSet<>(), from = new LinkedHashSet<>();
            for (LinkType.Pair pair : l.allowedPairs()) {
                if (pair.from() == t) to.add(pair.to().name());
                if (pair.to() == t) from.add(pair.from().name());
            }
            if (!to.isEmpty()) linkTypes.add(obj("linkType", l.name(), "label", l.forwardLabel(), "thisIs", "from", "otherTypes", to));
            if (!from.isEmpty() && !l.lateral()) linkTypes.add(obj("linkType", l.name(), "label", l.reverseLabel(), "thisIs", "to", "otherTypes", from));
        }
        out.put("links", linkTypes);
        if (t.hasWorkflow()) {
            out.put("actions", EnumSet.allOf(Action.class).stream().filter(x -> x.type() == t)
                    .map(x -> obj("action", x.name(), "label", x.label(), "needsReason", x.needsText())).toList());
        }
        return out;
    }

    private Object search(Context ctx, Args a) {
        long p = project(a);
        String q = a.str("query");
        Set<ItemType> only = EnumSet.noneOf(ItemType.class);
        for (String t : a.strs("types")) only.add(itemType(t));
        int limit = a.intIn("limit", 20, 1, 100);
        SearchResult r = search.search(p, q, only, limit, true);
        var out = new LinkedHashMap<String, Object>();
        out.put("items", r.items().stream().map(h -> {
            var m = ref(h.item());
            if (h.parentCode() != null) m.put("parent", h.parentCode());
            if (h.snippet() != null && !h.snippet().isBlank()) m.put("snippet", h.snippet());
            return m;
        }).toList());
        out.put("comments", r.comments().stream().limit(20).map(h -> {
            var m = new LinkedHashMap<String, Object>();
            m.put("threadId", h.threadId());
            m.put("commentId", h.commentId());
            m.put("item", ref(h.item()));
            m.put("snippet", h.snippet());
            return m;
        }).toList());
        if (only.isEmpty()) {
            out.put("documents", docs.search(p, q).stream().map(h -> {
                var m = ref(h.item());
                m.put("snippet", h.snippet());
                return m;
            }).toList());
        }
        return out;
    }

    private Object list(Context ctx, Args a) {
        long p = project(a);
        ItemType t = itemType(a.str("type"));
        Long bizId = a.optStr("biz") == null ? null : bizId(p, a.optStr("biz"));
        String origin = a.optStr("origin") == null ? null : switch (a.optStr("origin")) {
            case "현행", "CURRENT" -> "CURRENT";
            case "신규", "NEW" -> "NEW";
            default -> throw new ToolError("origin은 현행이나 신규입니다.");
        };
        List<String> statuses = a.strs("status");
        String text = a.optStr("query");
        McpReads.Filter f = new McpReads.Filter(a.optLong("parentId"), bizId, statuses.isEmpty() ? null : statuses, a.optLong("ownerId"),
                a.bool("mine", false) ? ctx.user().id() : null, origin, a.optLong("systemId"), text == null || text.isBlank() ? null : text.strip());
        int offset = a.intIn("offset", 0, 0, Integer.MAX_VALUE);
        int limit = a.intIn("limit", 50, 1, 200);
        ResolvedTemplate tpl = templates.resolve(p, t, bizId);
        List<FieldDef> shown = new ArrayList<>();
        for (String k : a.strs("fields")) {
            FieldDef d = field(tpl, k);
            if (d == null) throw new ToolError("이 유형에 없는 칸입니다: " + k + ". describe_type으로 칸을 보세요.");
            shown.add(d);
        }
        McpReads.Page page = reads.page(p, t, f, offset, limit, !shown.isEmpty());
        Map<Long, String> bizNames = projects.biz(p).stream().collect(Collectors.toMap(BizView::id, BizView::name));
        Map<Long, String> owners = reads.names(page.rows().stream().flatMap(r -> r.ownerIds().stream()).distinct().toList());
        Render render = new Render(p);
        List<Object> rows = new ArrayList<>();
        for (McpReads.Row r : page.rows()) {
            var m = new LinkedHashMap<String, Object>();
            m.put("id", r.id());
            m.put("code", r.code());
            m.put("name", r.name());
            if (r.status() != null) m.put("status", r.status());
            if (r.parentCode() != null) m.put("parent", r.parentCode());
            if (r.bizId() != null && t.kind() != ItemType.Kind.CHILD) m.put("biz", bizNames.get(r.bizId()));
            if (!r.ownerIds().isEmpty()) m.put("owner", String.join(", ", r.ownerIds().stream().map(o -> owners.getOrDefault(o, "")).toList()));
            if (r.updatedAt() != null) m.put("updatedAt", time(r.updatedAt()));
            if (!shown.isEmpty()) {
                var vals = new LinkedHashMap<String, Object>();
                for (FieldDef d : shown) vals.put(d.key(), render.value(d, r.fields().get(d.key()), LIST_CHARS));
                m.put("fields", vals);
            }
            rows.add(m);
        }
        var out = new LinkedHashMap<String, Object>();
        out.put("type", t.name());
        out.put("total", page.total());
        out.put("offset", offset);
        out.put("rows", rows);
        int next = offset + rows.size();
        if (next < page.total()) out.put("nextOffset", next);
        return out;
    }

    private Object item(Context ctx, Args a) {
        McpReads.Place place = place(a);
        ItemDto it = items.get(place.id());
        long p = place.projectId();
        ResolvedTemplate tpl = templates.resolve(p, it.type(), it.bizId());
        Render render = new Render(p);
        Map<Long, String> names = reads.names(java.util.stream.Stream.concat(it.ownerIds().stream(), java.util.stream.Stream.of(it.createdBy(), it.updatedBy()))
                .distinct().toList());
        var out = new LinkedHashMap<String, Object>();
        out.put("id", it.id());
        out.put("type", it.type().name());
        out.put("typeLabel", it.type().label());
        out.put("code", it.code());
        out.put("name", it.name());
        if (it.status() != null) out.put("status", it.status());
        out.put("version", it.version());
        if (place.deleted()) out.put("deleted", "in the 휴지통");
        if (it.bizId() != null) out.put("biz", bizLabel(p, it.bizId()));
        if (it.systemId() != null) {
            projects.systems(p).stream().filter(s -> s.id() == it.systemId()).findFirst().map(SystemView::name).ifPresent(n -> out.put("system", n));
        }
        if (it.origin() != null && it.type().kind() != ItemType.Kind.REQUIREMENT) {
            // 구분 as the list shows it: a 현행 one a BA 요구사항 or IT 요건 links to is 변경
            out.put("origin", "NEW".equals(it.origin()) ? "신규" : traces.reqLinked(List.of(it.id())).contains(it.id()) ? "변경" : "현행");
        }
        if (!it.ownerIds().isEmpty()) out.put("owners", it.ownerIds().stream().map(o -> obj("id", o, "name", names.getOrDefault(o, ""))).toList());
        if (it.parentId() != null) {
            items.labels(p, List.of(it.parentId())).stream().findFirst().ifPresent(r -> out.put("parent", ref(r)));
        }
        if (it.ownerItemId() != null) {
            var belong = new LinkedHashMap<String, Object>();
            items.labels(p, List.of(it.ownerItemId())).stream().findFirst().ifPresent(r -> belong.put("to", ref(r)));
            if (it.ownerSeq() != null) belong.put("seq", it.ownerSeq());
            if (it.ownerPartId() != null) items.labels(p, List.of(it.ownerPartId())).stream().findFirst().ifPresent(r -> belong.put("part", ref(r)));
            out.put("belongsTo", belong);
        }
        out.put("createdBy", names.getOrDefault(it.createdBy(), ""));
        out.put("updatedBy", names.getOrDefault(it.updatedBy(), ""));
        out.put("updatedAt", time(it.updatedAt()));
        out.put("youMayEdit", items.canEdit(ctx.user(), it.id()));
        out.put("url", ctx.baseUrl() + "/items/" + it.id());
        List<Object> fields = new ArrayList<>();
        for (FieldDef f : tpl.fields()) {
            var m = new LinkedHashMap<String, Object>();
            m.put("key", f.key());
            m.put("label", f.label());
            m.put("type", f.type().name());
            if (f.required()) m.put("required", true);
            Object v = render.value(f, it.fields().get(f.key()), FIELD_CHARS);
            if (v != null) m.put("value", v);
            fields.add(m);
        }
        out.put("fields", fields);
        if (it.type().child() != null) {
            List<ItemDto> kids = items.children(List.of(it.id())).getOrDefault(it.id(), List.of());
            ResolvedTemplate ct = templates.resolve(p, it.type().child(), it.bizId());
            var c = new LinkedHashMap<String, Object>();
            c.put("type", it.type().child().name());
            c.put("total", kids.size());
            c.put("fieldLabels", ct.fields().stream().collect(Collectors.toMap(FieldDef::key, FieldDef::label, (x, y) -> x, LinkedHashMap::new)));
            c.put("rows", kids.stream().limit(MAX_CHILDREN).map(k -> {
                var m = new LinkedHashMap<String, Object>();
                m.put("id", k.id());
                m.put("code", k.code());
                m.put("name", k.name());
                var vals = new LinkedHashMap<String, Object>();
                for (FieldDef f : ct.fields()) {
                    Object v = render.value(f, k.fields().get(f.key()), LIST_CHARS);
                    if (v != null) vals.put(f.key(), v);
                }
                if (!vals.isEmpty()) m.put("fields", vals);
                return m;
            }).toList());
            if (kids.size() > MAX_CHILDREN) c.put("note", "처음 " + MAX_CHILDREN + "행만 보입니다. list_items(type, parentId)로 나머지를 읽으세요.");
            out.put("children", c);
        }
        if (tpl.document()) {
            String doc = reads.document(it.id());
            out.put("document", doc == null ? "(빈 문서)" : cut(doc, DOC_CHARS));
        }
        int open = comments.countsFor(it.id()).values().stream().mapToInt(Integer::intValue).sum();
        if (open > 0) out.put("openComments", open);
        if (!place.deleted()) {
            FlowView flow = workflow.view(ctx.user(), it.id());
            ImpactView impact = flow.impact();
            if (impact != null && !impact.reasons().isEmpty()) {
                out.put("impact", impact.reasons().stream().limit(20).map(r -> {
                    var m = new LinkedHashMap<String, Object>();
                    m.put("changed", r.source().code() + " " + r.source().name());
                    if (r.summary() != null) m.put("what", r.summary());
                    if (r.at() != null) m.put("at", time(r.at()));
                    return m;
                }).toList());
            }
            if (it.type().hasWorkflow()) {
                out.put("actions", flow.actions().stream().map(x -> {
                    var m = new LinkedHashMap<String, Object>();
                    m.put("action", x.action().name());
                    m.put("label", x.label());
                    if (x.needsText()) m.put("needsReason", true);
                    if (x.refusal() != null) m.put("refused", x.refusal());
                    return m;
                }).toList());
                if (flow.round() != null) {
                    FlowView.RoundView r = flow.round();
                    out.put("confirmRound", obj("seq", r.seq(), "open", r.open(), "requestedBy", r.requestedBy().name(),
                            "recipients", r.recipients().stream().map(x -> x.user().name() + ": " + (x.answerLabel() == null ? "대기" : x.answerLabel())).toList()));
                }
            }
        }
        if (a.bool("history", false)) {
            List<HistoryEntry> all = history.list(it.id());
            List<Object> rows = new ArrayList<>();
            for (int i = all.size() - 1; i >= 0 && rows.size() < HISTORY_ROWS; i--) {
                HistoryEntry h = all.get(i);
                var m = new LinkedHashMap<String, Object>();
                m.put("at", time(h.changedAt()));
                m.put("by", h.changedByName());
                m.put("op", h.op());
                if (h.field() != null) m.put("field", label(tpl, h.field()));
                if (h.oldValue() != null) m.put("old", shortValue(h.oldValue()));
                if (h.newValue() != null) m.put("new", shortValue(h.newValue()));
                if (h.cause() != null) m.put("cause", CAUSE.equals(h.cause()) ? "AI" : h.cause());
                rows.add(m);
            }
            out.put("history", rows);
            if (all.size() > HISTORY_ROWS) out.put("historyNote", "최근 " + HISTORY_ROWS + "건만 보입니다. 전체는 상세의 이력 탭에 있습니다.");
        }
        return out;
    }

    private Object links(Context ctx, Args a) {
        McpReads.Place place = place(a);
        long id = place.id();
        LinkSet set = links.forItem(id);
        Map<Long, req.item.ItemLabel> ends = set.ends().stream().collect(Collectors.toMap(req.item.ItemLabel::id, e -> e, (x, y) -> x));
        List<Object> out = new ArrayList<>();
        for (LinkView l : set.links()) {
            boolean outgoing = l.fromId() == id;
            req.item.ItemLabel other = ends.get(outgoing ? l.toId() : l.fromId());
            var m = new LinkedHashMap<String, Object>();
            m.put("linkId", l.id());
            m.put("linkType", l.type().name());
            m.put("label", outgoing || l.type().lateral() ? l.type().forwardLabel() : l.type().reverseLabel());
            m.put("direction", outgoing ? "out" : "in");
            if (other != null) {
                m.put("other", obj("id", other.id(), "type", other.type().name(), "code", other.code(), "name", other.name() == null ? "" : other.name()));
            }
            if (l.attrs() != null && !l.attrs().isEmpty()) m.put("attrs", l.attrs());
            out.add(m);
        }
        var res = new LinkedHashMap<String, Object>();
        res.put("itemId", id);
        res.put("links", out);
        if (a.bool("trace", false)) {
            Trace t = traces.trace(id, a.intIn("depth", 2, 1, 5));
            int[] budget = {MAX_TRACE};
            res.put("upstream", flat(t.upstream(), 1, budget));
            res.put("downstream", flat(t.downstream(), 1, budget));
            if (t.truncated() || budget[0] <= 0) res.put("traceNote", "연결이 많아 일부만 보입니다. 연결 보기 화면이나 depth를 줄여 보세요.");
        }
        return res;
    }

    private static List<Object> flat(List<TraceNode> nodes, int depth, int[] budget) {
        List<Object> out = new ArrayList<>();
        for (TraceNode n : nodes) {
            if (budget[0]-- <= 0) break;
            var m = ref(n.item());
            m.put("depth", depth);
            m.put("via", n.via().name());
            if (n.seen()) m.put("seenElsewhere", true);
            out.add(m);
            if (!n.children().isEmpty()) out.addAll(flat(n.children(), depth + 1, budget));
        }
        return out;
    }

    private Object spec(Context ctx, Args a) {
        McpReads.Place place = place(a);
        DevSpec s = specs.spec(place.id(), null);
        Render render = new Render(place.projectId());
        var out = new LinkedHashMap<String, Object>();
        out.put("root", specItem(render, s.root(), true));
        List<Object> sections = new ArrayList<>();
        for (DevSpec.Section sec : s.sections()) {
            var m = new LinkedHashMap<String, Object>();
            m.put("part", sec.part().name());
            m.put("type", sec.type().name());
            m.put("items", sec.items().stream().map(i -> specItem(render, i, sec.part() != DevSpec.Part.USED_BY)).toList());
            sections.add(m);
        }
        out.put("sections", sections);
        if (!s.impact().isEmpty()) out.put("openImpact", s.impact().keySet());
        out.put("url", ctx.baseUrl() + "/items/" + place.id() + "/spec");
        return out;
    }

    private Map<String, Object> specItem(Render render, DevSpec.SpecItem si, boolean full) {
        ItemDto it = si.item();
        var m = new LinkedHashMap<String, Object>();
        m.put("id", it.id());
        m.put("code", it.code());
        m.put("name", it.name());
        if (it.status() != null) m.put("status", it.status());
        if (!si.via().isEmpty()) {
            m.put("via", si.via().stream().map(v -> v.up() ? v.type().reverseLabel() : v.type().forwardLabel()).distinct().toList());
            List<Object> notes = si.via().stream().map(v -> v.attrs() == null ? null : v.attrs().get("note")).filter(java.util.Objects::nonNull).toList();
            if (!notes.isEmpty()) m.put("linkNotes", notes);
        }
        if (full) {
            ResolvedTemplate tpl = templates.resolve(render.projectId, it.type(), it.bizId());
            var vals = new LinkedHashMap<String, Object>();
            for (FieldDef f : tpl.fields()) {
                Object v = render.value(f, it.fields().get(f.key()), 1_000);
                if (v != null) vals.put(f.label(), v);
            }
            if (!vals.isEmpty()) m.put("fields", vals);
            if (!si.children().isEmpty()) {
                ResolvedTemplate ct = templates.resolve(render.projectId, si.children().getFirst().type(), it.bizId());
                m.put("children", si.children().stream().limit(MAX_CHILDREN).map(c -> {
                    var cm = new LinkedHashMap<String, Object>();
                    cm.put("code", c.code());
                    cm.put("name", c.name());
                    for (FieldDef f : ct.fields()) {
                        Object v = render.value(f, c.fields().get(f.key()), LIST_CHARS);
                        if (v != null) cm.put(f.label(), v);
                    }
                    return cm;
                }).toList());
            }
        }
        return m;
    }

    private Object comments(Context ctx, Args a) {
        McpReads.Place place = place(a);
        String state = a.optStr("state") == null ? "all" : a.optStr("state");
        if (!Set.of("open", "resolved", "all").contains(state)) throw new ToolError("state는 open, resolved, all 가운데 하나입니다.");
        ItemDto it = items.get(place.id());
        ResolvedTemplate tpl = templates.resolve(place.projectId(), it.type(), it.bizId());
        List<ThreadView> threads = comments.forItem(place.id());
        Set<Long> people = new LinkedHashSet<>();
        threads.forEach(t -> t.comments().forEach(c -> people.add(c.authorId())));
        Map<Long, String> names = reads.names(people);
        List<Object> out = new ArrayList<>();
        for (ThreadView t : threads) {
            boolean resolved = t.resolvedAt() != null;
            if (state.equals("open") && resolved || state.equals("resolved") && !resolved) continue;
            var m = new LinkedHashMap<String, Object>();
            m.put("threadId", t.id());
            m.put("on", t.anchor() != null ? "문서 글: " + t.anchor().quote() : t.field() == null ? "행" : label(tpl, t.field()));
            m.put("resolved", resolved);
            List<Object> cs = new ArrayList<>();
            for (CommentView c : t.comments()) {
                var cm = new LinkedHashMap<String, Object>();
                cm.put("id", c.id());
                cm.put("by", names.getOrDefault(c.authorId(), ""));
                cm.put("at", time(c.createdAt()));
                if (c.deleted()) cm.put("deleted", true);
                else cm.put("body", cut(c.body(), FIELD_CHARS));
                if (!c.attachments().isEmpty()) cm.put("files", c.attachments().size());
                cs.add(cm);
            }
            m.put("comments", cs);
            out.add(m);
        }
        return obj("itemId", place.id(), "threads", out);
    }

    // ---- 화면 HTML

    private McpReads.Place screenPlace(Args a) {
        McpReads.Place place = live(place(a));
        if (place.type() != ItemType.SCREEN) throw new ToolError("화면이 아닙니다: " + place.type().label() + ". 화면의 itemId나 code를 넣으세요.");
        return place;
    }

    private Object screen(Context ctx, Args a) {
        Long v = a.optLong("version");
        return screens.read(ctx.user(), ctx.baseUrl(), screenPlace(a), v == null ? null : v.intValue(), a.optStr("path"),
                a.intIn("offset", 0, 0, Integer.MAX_VALUE), a.bool("source", true));
    }

    private Object listDecks(Context ctx, Args a) {
        long p = project(a);
        Long bizId = a.optStr("biz") == null ? null : bizId(p, a.optStr("biz"));
        Long goalId = a.optStr("goal") == null ? null : live(byCode(p, a.str("goal").strip(), ItemType.GOAL)).id();
        Map<Long, BizView> biz = new HashMap<>();
        projects.biz(p).forEach(b -> biz.put(b.id(), b));
        return obj("decks", decks.list(p, bizId, goalId, biz));
    }

    private Object readDeck(Context ctx, Args a) {
        Long v = a.optLong("version");
        return decks.read(ctx.user(), deckId(a), v == null ? null : v.intValue(), a.intIn("from", 1, 1, Integer.MAX_VALUE));
    }

    private Object readSheet(Context ctx, Args a) {
        Long v = a.optLong("version");
        return decks.sheet(ctx.user(), deckId(a), v == null ? null : v.intValue(), a.optStr("sheet"), a.intIn("from", 1, 1, Integer.MAX_VALUE));
    }

    private Object slideImage(Context ctx, Args a) {
        Long v = a.optLong("version");
        return decks.image(deckId(a), v == null ? null : v.intValue(), a.intIn("no", 1, 1, Integer.MAX_VALUE));
    }

    private static long deckId(Args a) {
        Long id = a.optLong("deckId");
        if (id == null) throw new ToolError("deckId를 넣으세요. list_decks로 기획서를 보세요.");
        return id;
    }

    private Object uploadScreen(Context ctx, Args a) {
        McpReads.Place place = screenPlace(a);
        Map<String, String> files = new LinkedHashMap<>();
        if (a.optStr("html") != null) files.put(screens.pageName(ctx.user(), place.id()), a.str("html"));
        for (Map<String, Object> f : a.maps("files")) {
            Object path = f.get("path"), content = f.get("content");
            if (!(path instanceof String ps) || ps.isBlank() || !(content instanceof String cs)) {
                throw new ToolError("files의 각 항목은 {path, content}입니다. 둘 다 글자로 넣으세요.");
            }
            files.put(ps.strip(), cs);
        }
        if (files.isEmpty()) throw new ToolError("html이나 files를 넣으세요.");
        return screens.upload(ctx.user(), ctx.baseUrl(), place.id(), files);
    }

    private Object pinScreen(Context ctx, Args a) {
        McpReads.Place place = screenPlace(a);
        Long target = a.optLong("targetId");
        if (target == null && a.optStr("targetCode") != null) target = live(byCode(place.projectId(), a.str("targetCode").strip(), null)).id();
        Long v = a.optLong("version");
        return screens.pin(ctx.user(), place.id(), target, a.optStr("comment"), v == null ? null : v.intValue(), a.optStr("page"),
                a.str("selector").strip(), a.optDouble("fx"), a.optDouble("fy"), 0, 0);
    }

    private Object unpinScreen(Context ctx, Args a) {
        screens.unpin(ctx.user(), a.longValue("pinId"));
        return obj("removed", a.longValue("pinId"));
    }

    private Object diffScreen(Context ctx, Args a) {
        McpReads.Place place = screenPlace(a);
        return screens.diff(place.id(), (int) a.longValue("from"), (int) a.longValue("to"), a.optStr("path"));
    }

    // ---- writes

    private Object create(Context ctx, Args a) {
        long p = project(a);
        ItemType t = itemType(a.str("type"));
        Long parentId = a.optLong("parentId");
        if (t.kind() == ItemType.Kind.CHILD && parentId == null) throw new ToolError(t.label() + "는 parentId(" + t.parent().label() + ")가 필요합니다.");
        Map<String, Object> raw = a.map("values");
        // the fields a 업무 adds are named only in its own view: a child's 업무 is its parent's
        Long biz = parentId != null ? reads.place(parentId).map(x -> items.get(x.id()).bizId()).orElse(null)
                : addresses(t, templates.resolve(p, t, null), raw).get("biz") instanceof String b && !b.isBlank() ? bizIdOrNull(p, b) : null;
        ResolvedTemplate tpl = templates.resolve(p, t, biz);
        Map<String, Object> values = addresses(t, tpl, raw);
        belongingIds(p, values);
        BatchResult r = items.applyWithCause(ctx.user(), p, new Batch(List.of(new NewItem(t, parentId, null, values)), List.of(), List.of(), List.of(), List.of()),
                CAUSE);
        Long id = r.createdIds().isEmpty() ? null : r.createdIds().getFirst();
        if (id == null) throw new ToolError("만들지 못했습니다. " + rejections(tpl, r.rejected()));
        ItemDto made = items.get(id);
        var out = new LinkedHashMap<String, Object>();
        out.put("id", id);
        out.put("code", made.code());
        out.put("version", made.version());
        out.put("url", ctx.baseUrl() + "/items/" + id);
        if (!r.rejected().isEmpty()) {
            throw new ToolError("항목은 만들었습니다: " + json.writeValueAsString(out) + "\n반영하지 못한 칸: " + rejections(tpl, r.rejected()));
        }
        return out;
    }

    private Object update(Context ctx, Args a) {
        McpReads.Place place = live(place(a));
        long version = a.longValue("version");
        ItemDto it = items.get(place.id());
        ResolvedTemplate tpl = templates.resolve(place.projectId(), it.type(), it.bizId());
        Map<String, Object> values = addresses(it.type(), tpl, a.map("values"));
        belongingIds(place.projectId(), values);
        if (values.isEmpty()) throw new ToolError("values에 바꿀 칸을 넣으세요.");
        if (values.containsKey("status")) throw new ToolError("상태는 change_status로 바꿉니다.");
        List<FieldEdit> edits = values.entrySet().stream().map(e -> new FieldEdit(it.id(), e.getKey(), blankToNull(e.getValue()))).toList();
        BatchResult r = guarded(ctx, place, version, values.containsKey("biz"), new Batch(List.of(), edits, List.of(), List.of(), List.of()));
        return written(ctx, tpl, it.id(), r);
    }

    private Object status(Context ctx, Args a) {
        McpReads.Place place = live(place(a));
        ItemDto it = items.get(place.id());
        Long version = a.optLong("version");
        if (it.type().hasWorkflow()) {
            String name = a.optStr("action");
            if (name == null) {
                FlowView v = workflow.view(ctx.user(), it.id());
                throw new ToolError(it.type().label() + "의 상태는 진행 동작으로만 바뀝니다. action에 넣을 수 있는 것: "
                        + v.actions().stream().map(x -> x.action().name() + "(" + x.label() + (x.refusal() == null ? "" : ", 지금은 안 됨: " + x.refusal()) + ")")
                        .collect(Collectors.joining(", ")));
            }
            Action action = action(it.type(), name);
            if (version != null && version != it.version()) throw stale(version, it.version());
            FlowView v = workflow.act(ctx.user(), it.id(), action, a.optStr("reason"), null, version);
            ItemDto now = items.get(it.id());
            var out = new LinkedHashMap<String, Object>();
            out.put("id", it.id());
            out.put("status", v.status());
            out.put("version", now.version());
            out.put("actions", v.actions().stream().filter(x -> x.refusal() == null).map(x -> x.action().name()).toList());
            return out;
        }
        if (a.optStr("action") != null && a.optStr("status") == null) throw new ToolError(it.type().label() + "에는 진행 동작이 없습니다. status에 새 상태를 넣으세요.");
        String to = a.str("status");
        if (version == null) throw new ToolError("version이 필요합니다. get_item으로 읽은 version을 넣으세요.");
        ResolvedTemplate tpl = templates.resolve(place.projectId(), it.type(), it.bizId());
        BatchResult r = guarded(ctx, place, version, false,
                new Batch(List.of(), List.of(new FieldEdit(it.id(), "status", to, a.optStr("reason"))), List.of(), List.of(), List.of()));
        return written(ctx, tpl, it.id(), r);
    }

    private Object delete(Context ctx, Args a) {
        McpReads.Place place = live(place(a));
        long version = a.longValue("version");
        ItemDto it = items.get(place.id());
        ResolvedTemplate tpl = templates.resolve(place.projectId(), it.type(), it.bizId());
        BatchResult r = guarded(ctx, place, version, true, new Batch(List.of(), List.of(), List.of(it.id()), List.of(), List.of()));
        if (!r.rejected().isEmpty()) throw new ToolError("지우지 못했습니다. " + rejections(tpl, r.rejected()));
        return obj("id", it.id(), "deleted", "휴지통으로 옮겼습니다.", "alsoDeleted", Math.max(0, r.deleted().size() - 1));
    }

    private Object link(Context ctx, Args a) {
        LinkType type = linkType(a.str("linkType"));
        McpReads.Place from = end(a, "fromId", "fromCode");
        McpReads.Place to = end(a, "toId", "toCode");
        if (!type.allows(from.type(), to.type()) && type.allows(to.type(), from.type())) {
            McpReads.Place x = from;
            from = to;
            to = x;
        }
        LinkView v = links.add(ctx.user(), type, from.id(), to.id(), a.optMap("attrs"));
        return obj("linkId", v.id(), "linkType", v.type().name(), "fromId", v.fromId(), "toId", v.toId());
    }

    private Object unlink(Context ctx, Args a) {
        long id = a.longValue("linkId");
        links.remove(ctx.user(), id);
        return obj("linkId", id, "removed", true);
    }

    private Object comment(Context ctx, Args a) {
        String body = a.str("body");
        Long threadId = a.optLong("threadId");
        long thread;
        long commentId;
        if (threadId != null) {
            CommentView c = comments.reply(ctx.user(), threadId, body);
            thread = threadId;
            commentId = c.id();
        } else {
            McpReads.Place place = live(place(a));
            String field = null;
            if (a.optStr("field") != null) {
                ItemDto it = items.get(place.id());
                field = address(templates.resolve(place.projectId(), it.type(), it.bizId()), a.optStr("field"));
            }
            ThreadView t = comments.create(ctx.user(), place.id(), field, body);
            thread = t.id();
            commentId = t.comments().getFirst().id();
        }
        var out = new LinkedHashMap<String, Object>();
        out.put("threadId", thread);
        out.put("commentId", commentId);
        if (a.bool("resolve", false)) {
            comments.resolve(ctx.user(), thread);
            out.put("resolved", true);
        }
        return out;
    }

    /**
     * The batch, after checking under the item's row lock (and its children's, when the batch moves or deletes them, in a
     * batch's own order) that the item is still at {@code version}; the batch joins that transaction.
     */
    private BatchResult guarded(Context ctx, McpReads.Place place, long version, boolean children, Batch b) {
        return items.withLockRetry(status -> {
            long now = reads.lockVersion(place.id(), children).orElseThrow(() -> new ToolError("항목을 찾을 수 없습니다. 지워졌을 수 있습니다."));
            if (now != version) throw stale(version, now);
            return items.applyWithCause(ctx.user(), place.projectId(), b, CAUSE);
        });
    }

    private static ToolError stale(long seen, long now) {
        return new ToolError("그 사이에 이 항목이 바뀌었습니다(읽은 version " + seen + ", 지금 " + now + "). 아무것도 바꾸지 않았습니다. get_item으로 다시 읽고 하세요. (STALE)");
    }

    private Object written(Context ctx, ResolvedTemplate tpl, long id, BatchResult r) {
        ItemDto now = items.get(id);
        var out = new LinkedHashMap<String, Object>();
        out.put("id", id);
        out.put("code", now.code());
        if (now.status() != null) out.put("status", now.status());
        out.put("version", now.version());
        if (!r.rejected().isEmpty()) {
            boolean any = r.changed().stream().anyMatch(d -> d.id() == id);
            throw new ToolError((any ? "일부만 바꿨습니다: " : "바꾸지 못했습니다: ") + json.writeValueAsString(out) + "\n" + rejections(tpl, r.rejected()));
        }
        return out;
    }

    /** 소속 and 화면 요소 given by code become the item ids the batch takes. */
    private void belongingIds(long p, Map<String, Object> values) {
        for (String k : List.of("ownerItem", "ownerPart")) {
            if (values.get(k) instanceof String s && !s.isBlank() && !s.strip().matches("\\d{1,18}")) values.put(k, live(byCode(p, s.strip(), null)).id());
        }
    }

    private static String rejections(ResolvedTemplate tpl, List<Rejection> rejected) {
        return rejected.stream().map(x -> (x.field() == null ? "" : label(tpl, x.field()) + ": ") + x.message() + hint(x.code()) + " (" + x.code() + ")")
                .collect(Collectors.joining("\n"));
    }

    // ---- arguments

    private long project(Args a) {
        Long id = a.optLong("projectId");
        List<ProjectView> all = projects.projects();
        if (all.isEmpty()) throw new ToolError("프로젝트가 없습니다.");
        if (id == null) return all.getFirst().id();
        if (all.stream().noneMatch(p -> p.id() == id)) throw new ToolError("없는 프로젝트입니다: " + id + ". get_context로 프로젝트를 보세요.");
        return id;
    }

    /** The item named by itemId, or by code (and type) in the project. */
    private McpReads.Place place(Args a) {
        Long id = a.optLong("itemId");
        if (id != null) return reads.place(id).orElseThrow(() -> new ToolError("항목을 찾을 수 없습니다: " + id));
        String code = a.optStr("code");
        if (code == null) throw new ToolError("itemId나 code를 넣으세요.");
        return byCode(project(a), code.strip(), a.optStr("type") == null ? null : itemType(a.optStr("type")));
    }

    private McpReads.Place end(Args a, String idKey, String codeKey) {
        Long id = a.optLong(idKey);
        if (id != null) return live(reads.place(id).orElseThrow(() -> new ToolError("항목을 찾을 수 없습니다: " + id)));
        String code = a.optStr(codeKey);
        if (code == null) throw new ToolError(idKey + "나 " + codeKey + "를 넣으세요.");
        return byCode(project(a), code.strip(), null);
    }

    private McpReads.Place byCode(long p, String code, ItemType type) {
        List<McpReads.Place> found = reads.byCode(p, code, type);
        if (found.isEmpty()) throw new ToolError("코드가 " + code + "인 항목이 없습니다. search로 찾아 보세요.");
        if (found.size() > 1) {
            throw new ToolError("코드 " + code + "인 항목이 여럿입니다: " + found.stream().map(x -> x.type().name() + " id " + x.id()).collect(Collectors.joining(", "))
                    + ". type이나 itemId를 넣으세요.");
        }
        return found.getFirst();
    }

    private static McpReads.Place live(McpReads.Place p) {
        if (p.deleted()) throw new ToolError("휴지통에 있는 항목입니다. 화면의 휴지통에서 되살린 뒤 하세요.");
        return p;
    }

    static ItemType itemType(String s) {
        String t = s.strip();
        for (ItemType x : ItemType.values()) if (x.name().equalsIgnoreCase(t) || x.label().equals(t)) return x;
        throw new ToolError("알 수 없는 항목 유형입니다: " + s + ". 쓸 수 있는 것: "
                + java.util.Arrays.stream(ItemType.values()).map(x -> x.name() + "(" + x.label() + ")").collect(Collectors.joining(", ")));
    }

    private static LinkType linkType(String s) {
        for (LinkType x : LinkType.values()) if (x.name().equalsIgnoreCase(s.strip())) return x;
        throw new ToolError("알 수 없는 연결 종류입니다: " + s + ". 쓸 수 있는 것: " + linkTypes());
    }

    private static Action action(ItemType type, String s) {
        for (Action x : Action.values()) {
            if (x.type() == type && (x.name().equalsIgnoreCase(s.strip()) || x.label().equals(s.strip()))) return x;
        }
        throw new ToolError(type.label() + "에 없는 진행 동작입니다: " + s + ". 쓸 수 있는 것: "
                + java.util.Arrays.stream(Action.values()).filter(x -> x.type() == type).map(x -> x.name() + "(" + x.label() + ")").collect(Collectors.joining(", ")));
    }

    private static String linkTypes() {
        List<String> out = new ArrayList<>();
        for (LinkType l : LinkType.values()) {
            Map<ItemType, List<String>> byFrom = new LinkedHashMap<>();
            for (LinkType.Pair p : l.allowedPairs()) byFrom.computeIfAbsent(p.from(), k -> new ArrayList<>()).add(p.to().label());
            String pairs = byFrom.entrySet().stream().map(e -> e.getKey().label() + " → " + (e.getValue().size() > 4 ? "산출물과 하위 항목" : String.join("/", e.getValue())))
                    .collect(Collectors.joining(", "));
            out.add(l.name() + " (" + l.forwardLabel() + ": " + pairs + ")");
        }
        return String.join(". ", out);
    }

    private Long bizId(long p, String s) {
        Long id = bizIdOrNull(p, s);
        if (id == null) throw new ToolError("알 수 없는 업무입니다: " + s + ". get_context로 업무를 보세요.");
        return id;
    }

    private Long bizIdOrNull(long p, String s) {
        String t = s.strip();
        for (BizView b : projects.biz(p)) {
            if (String.valueOf(b.id()).equals(t) || b.code().equals(t) || b.name().equals(t)) return b.id();
        }
        return null;
    }

    private Map<String, Object> bizLabel(long p, long bizId) {
        return projects.biz(p).stream().filter(b -> b.id() == bizId).findFirst().map(McpTools::biz).orElse(obj("id", bizId));
    }

    private static Map<String, Object> biz(BizView b) {
        return obj("id", b.id(), "code", b.code(), "name", b.name());
    }

    private static final Map<String, String> CORE = Map.ofEntries(Map.entry("code", "code"), Map.entry("코드", "code"),
            Map.entry("name", "name"), Map.entry("이름", "name"), Map.entry("biz", "biz"), Map.entry("업무", "biz"),
            Map.entry("system", "system"), Map.entry("현행 시스템", "system"), Map.entry("origin", "origin"), Map.entry("구분", "origin"),
            Map.entry("owner", "owner"), Map.entry("담당자", "owner"), Map.entry("status", "status"), Map.entry("상태", "status"),
            Map.entry("ownerItem", "ownerItem"), Map.entry("소속", "ownerItem"), Map.entry("ownerPart", "ownerPart"), Map.entry("화면 요소", "ownerPart"));

    /** Values keyed by the batch's addresses ({@link #address}). */
    private static Map<String, Object> addresses(ItemType type, ResolvedTemplate tpl, Map<String, Object> raw) {
        Map<String, Object> out = new LinkedHashMap<>();
        raw.forEach((k, v) -> out.put(address(tpl, k), v));
        return out;
    }

    /** The batch's address of a field named by its address, its key or its label (Korean or English for the core ones). */
    private static String address(ResolvedTemplate tpl, String name) {
        String key = name.strip();
        String core = CORE.get(key);
        if (core != null) return core;
        FieldDef f = field(tpl, key);
        return f != null ? "fields." + f.key() : key;
    }

    /** The template field named by {@code fields.<key>}, its key or its label. */
    private static FieldDef field(ResolvedTemplate tpl, String name) {
        String n = name.startsWith("fields.") ? name.substring("fields.".length()) : name;
        for (FieldDef f : tpl.fields()) if (f.key().equals(n)) return f;
        for (FieldDef f : tpl.fields()) if (f.label().equals(n)) return f;
        return null;
    }

    private static String label(ResolvedTemplate tpl, String address) {
        for (Map.Entry<String, String> e : CORE.entrySet()) {
            if (e.getValue().equals(address) && !e.getKey().equals(address)) return e.getKey();
        }
        FieldDef f = address.startsWith("fields.") ? field(tpl, address) : null;
        if (f != null) return f.label() + " (" + address + ")";
        if (address.startsWith("link.")) return "연결 " + address.substring("link.".length());
        return address;
    }

    private static Object blankToNull(Object v) {
        return v instanceof String s && s.isBlank() ? null : v;
    }

    private static String kind(ItemType t) {
        return switch (t.kind()) {
            case REQUIREMENT -> "요구사항";
            case DELIVERABLE -> "산출물";
            case CHILD -> "하위 항목";
        };
    }

    // ---- values as the AI reads them

    /** Field values as text an AI reads: rich text as its text, a person by name, an item by code and name. */
    private final class Render {
        final long projectId;
        private final Map<Long, String> people = new HashMap<>();
        private final Map<Long, String> refs = new HashMap<>();

        Render(long projectId) {
            this.projectId = projectId;
        }

        Object value(FieldDef f, Object v, int max) {
            if (v == null) return null;
            return switch (f.type()) {
                case RICH_TEXT -> {
                    String t = RichText.textOf(v);
                    yield t == null || t.isBlank() ? null : cut(t, max);
                }
                case TEXT, LONG_TEXT -> cut(String.valueOf(v), max);
                case USER -> v instanceof Number n ? person(n.longValue()) : v;
                case ITEM_REF -> v instanceof Number n ? item(n.longValue()) : v;
                default -> v;
            };
        }

        private String person(long id) {
            return people.computeIfAbsent(id, k -> reads.names(List.of(k)).getOrDefault(k, "#" + k));
        }

        private String item(long id) {
            return refs.computeIfAbsent(id, k -> items.labels(projectId, List.of(k)).stream().findFirst()
                    .map(r -> r.code() + " " + (r.name() == null ? "" : r.name())).orElse("(지워진 항목 " + k + ")"));
        }
    }

    private static Object shortValue(Object v) {
        if (RichText.isRich(v)) return cut(RichText.textOf(v), LIST_CHARS);
        if (v instanceof String s) return cut(s, LIST_CHARS);
        return v;
    }

    static String cut(String s, int max) {
        if (s == null || s.length() <= max) return s;
        return s.substring(0, max) + "…(" + s.length() + "자 중 " + max + "자만 보입니다)";
    }

    private static String time(Instant at) {
        return at == null ? null : SEOUL.format(at);
    }

    private static LinkedHashMap<String, Object> ref(ItemRef r) {
        var m = new LinkedHashMap<String, Object>();
        m.put("id", r.id());
        m.put("type", r.type().name());
        m.put("code", r.code());
        m.put("name", r.name() == null ? "" : r.name());
        if (r.status() != null) m.put("status", r.status());
        return m;
    }

    /** A map in the order its keys are given, so a result reads as written. */
    static Map<String, Object> obj(Object... kv) {
        var m = new LinkedHashMap<String, Object>();
        for (int i = 0; i < kv.length; i += 2) m.put((String) kv[i], kv[i + 1]);
        return m;
    }

    // ---- schemas

    private static Map<String, Object> p(String name, String type, String description) {
        return p(name, type, description, null);
    }

    private static Map<String, Object> p(String name, String type, String description, Map<String, Object> items) {
        var m = new LinkedHashMap<String, Object>();
        m.put("name", name);
        m.put("type", type);
        if (description != null) m.put("description", description);
        if (items != null) m.put("items", items);
        return m;
    }

    private static Map<String, Object> type() {
        return p("type", "string", "Item type: SCREEN, PROGRAM, … or its label (화면, 프로그램, …). get_context lists them.");
    }

    @SafeVarargs
    private static List<Map<String, Object>> props(Map<String, Object>... ps) {
        return List.of(ps);
    }

    @SafeVarargs
    private static List<Map<String, Object>> itemProps(Map<String, Object>... more) {
        List<Map<String, Object>> out = new ArrayList<>(List.of(p("itemId", "integer", "The item's id."),
                p("code", "string", "Instead of itemId: the item's code, such as SCR-0012."),
                p("type", "string", "With code, when two types share it."), p("projectId", "integer", "With code.")));
        out.addAll(List.of(more));
        return out;
    }

    private static Map<String, Object> schema(List<Map<String, Object>> props, String... required) {
        var properties = new LinkedHashMap<String, Object>();
        for (Map<String, Object> p : props) {
            var m = new LinkedHashMap<>(p);
            properties.put((String) m.remove("name"), m);
        }
        var s = new LinkedHashMap<String, Object>();
        s.put("type", "object");
        s.put("properties", properties);
        if (required.length > 0) s.put("required", List.of(required));
        return s;
    }

    // ---- arguments as given

    /** A tool's arguments, each read as the type it should be or refused with a message the AI can act on. */
    static final class Args {
        private final Map<?, ?> m;

        Args(Map<?, ?> m) {
            this.m = m;
        }

        Long optLong(String k) {
            Object v = m.get(k);
            if (v == null) return null;
            if (v instanceof Number n && n.doubleValue() == Math.rint(n.doubleValue())) return n.longValue();
            if (v instanceof String s && s.strip().matches("-?\\d{1,18}")) return Long.parseLong(s.strip());
            throw new ToolError(k + "는 정수입니다: " + v);
        }

        long longValue(String k) {
            Long v = optLong(k);
            if (v == null) throw new ToolError(k + "가 필요합니다.");
            return v;
        }

        int intIn(String k, int def, int min, int max) {
            Long v = optLong(k);
            if (v == null) return def;
            return (int) Math.max(min, Math.min(max, v));
        }

        String optStr(String k) {
            Object v = m.get(k);
            if (v == null) return null;
            String s = v instanceof String x ? x : String.valueOf(v);
            return s.isBlank() ? null : s;
        }

        String str(String k) {
            String s = optStr(k);
            if (s == null) throw new ToolError(k + "가 필요합니다.");
            return s;
        }

        boolean bool(String k, boolean def) {
            Object v = m.get(k);
            if (v == null) return def;
            if (v instanceof Boolean b) return b;
            return "true".equalsIgnoreCase(String.valueOf(v));
        }

        List<String> strs(String k) {
            Object v = m.get(k);
            if (v == null) return List.of();
            if (v instanceof Collection<?> c) return c.stream().filter(java.util.Objects::nonNull).map(String::valueOf).map(String::strip)
                    .filter(s -> !s.isEmpty()).toList();
            return java.util.Arrays.stream(String.valueOf(v).split(",")).map(String::strip).filter(s -> !s.isEmpty()).toList();
        }

        @SuppressWarnings("unchecked")
        Map<String, Object> map(String k) {
            Map<String, Object> v = optMap(k);
            if (v == null) throw new ToolError(k + "가 필요합니다. 칸 키나 이름마다 값을 넣은 객체입니다.");
            return v;
        }

        @SuppressWarnings("unchecked")
        List<Map<String, Object>> maps(String k) {
            Object v = m.get(k);
            if (v == null) return List.of();
            if (!(v instanceof Collection<?> c)) throw new ToolError(k + "는 객체의 배열입니다.");
            List<Map<String, Object>> out = new ArrayList<>();
            for (Object x : c) {
                if (!(x instanceof Map<?, ?> map)) throw new ToolError(k + "의 각 항목은 객체입니다.");
                out.add((Map<String, Object>) map);
            }
            return out;
        }

        Double optDouble(String k) {
            Object v = m.get(k);
            if (v == null) return null;
            if (v instanceof Number n) return n.doubleValue();
            try {
                return Double.parseDouble(String.valueOf(v).strip());
            } catch (NumberFormatException e) {
                throw new ToolError(k + "는 숫자입니다: " + v);
            }
        }

        @SuppressWarnings("unchecked")
        Map<String, Object> optMap(String k) {
            Object v = m.get(k);
            if (v == null) return null;
            if (!(v instanceof Map<?, ?> map)) throw new ToolError(k + "는 객체입니다.");
            return (Map<String, Object>) map;
        }
    }
}
