package req.comment;

import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.meta.ItemType;
import tools.jackson.databind.JsonNode;

/** Comments over REST, for every signed-in role; the rules are in {@link CommentService}. */
@RestController
public class CommentController {

    /** POST /api/items/{id}/comments: {@code field} null for a row comment; {@code anchor} for a text range of the document. */
    record NewThread(String field, String body, JsonNode anchor) {}

    record Body(String body) {}

    /** PUT /api/threads/{t}/anchor: the anchor the caller saw, and where its words are now. */
    record Move(JsonNode from, JsonNode to) {}

    private final CommentService comments;

    public CommentController(CommentService comments) {
        this.comments = comments;
    }

    @GetMapping("/api/items/{id}/comments")
    List<ThreadView> forItem(@PathVariable long id) {
        return comments.forItem(id);
    }

    @PostMapping("/api/items/{id}/comments")
    ThreadView create(UserPrincipal u, @PathVariable long id, @RequestBody NewThread b) {
        if (b.anchor() == null || b.anchor().isNull()) return comments.create(u, id, b.field(), b.body());
        if (b.field() != null) throw RangeAnchor.invalid("문서의 글에 단 댓글은 칸을 고르지 않습니다.");
        return comments.createOnRange(u, id, RangeAnchor.parse(b.anchor()), b.body());
    }

    /** One item's open threads by field ({@code _row} for row threads), for a store of that item alone. */
    @GetMapping("/api/items/{id}/comment-counts")
    Map<String, Integer> counts(@PathVariable long id) {
        return comments.countsFor(id);
    }

    @PostMapping("/api/threads/{t}/comments")
    CommentView reply(UserPrincipal u, @PathVariable long t, @RequestBody Body b) {
        return comments.reply(u, t, b.body());
    }

    @PatchMapping("/api/comments/{c}")
    CommentView edit(UserPrincipal u, @PathVariable long c, @RequestBody Body b) {
        return comments.edit(u, c, b.body());
    }

    @DeleteMapping("/api/comments/{c}")
    Map<String, Object> delete(UserPrincipal u, @PathVariable long c) {
        comments.delete(u, c);
        return Map.of("ok", true);
    }

    @PutMapping("/api/threads/{t}/anchor")
    ThreadView move(UserPrincipal u, @PathVariable long t, @RequestBody Move b) {
        return comments.moveAnchor(u, t, RangeAnchor.parse(b.from()), RangeAnchor.parse(b.to()));
    }

    @PostMapping("/api/threads/{t}/resolve")
    ThreadView resolve(UserPrincipal u, @PathVariable long t) {
        return comments.resolve(u, t);
    }

    @PostMapping("/api/threads/{t}/reopen")
    ThreadView reopen(UserPrincipal u, @PathVariable long t) {
        return comments.reopen(u, t);
    }

    /**
     * The list's 댓글 panel: {@code state} open or resolved (both when absent), {@code mentioned=me} for threads with a
     * comment mentioning the caller; the 200 with the newest activity, newest first.
     */
    @GetMapping("/api/projects/{p}/threads")
    List<ThreadView> forList(UserPrincipal u, @PathVariable long p, @RequestParam ItemType type, @RequestParam(required = false) Long parent,
            @RequestParam(required = false) String state, @RequestParam(required = false) String mentioned) {
        Boolean resolved = switch (state == null ? "" : state) {
            case "" -> null;
            case "open" -> false;
            case "resolved" -> true;
            default -> throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "state는 open 또는 resolved입니다.");
        };
        if (mentioned != null && !mentioned.equals("me")) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "mentioned는 me만 쓸 수 있습니다.");
        }
        return comments.forList(p, type, parent, resolved, mentioned == null ? null : u.id());
    }
}
