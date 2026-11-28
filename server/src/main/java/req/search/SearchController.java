package req.search;

import java.util.EnumSet;
import java.util.List;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.common.ApiException;
import req.doc.DocService;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.meta.LinkType;

/**
 * GET /api/projects/{p}/search?q=&types=SCREEN,PROGRAM&limit=&comments=false&lead=BIZ_REQ&first=5&documents=true, for
 * every signed-in role. The top bar asks once a keystroke: its 요구사항 first, the rest, and the documents.
 */
@RestController
public class SearchController {

    private final SearchService search;
    private final DocService docs;

    public SearchController(SearchService search, DocService docs) {
        this.search = search;
        this.docs = docs;
    }

    @GetMapping("/api/projects/{p}/search")
    SearchResult search(@PathVariable long p, @RequestParam(defaultValue = "") String q, @RequestParam(required = false) String types,
            @RequestParam(defaultValue = "" + SearchService.DEFAULT_LIMIT) int limit, @RequestParam(defaultValue = "true") boolean comments,
            @RequestParam(required = false) String lead, @RequestParam(defaultValue = "0") int first, @RequestParam(defaultValue = "false") boolean documents) {
        SearchResult found = search.search(p, q, parse(types), limit, comments, parse(lead), first);
        if (!documents) return found;
        return found.withDocuments(docs.search(p, q).stream().map(h -> new ItemHit(h.item(), h.parentCode(), h.snippet())).toList());
    }

    /**
     * GET /api/projects/{p}/items/similar?types=BIZ_REQ,BA_REQ&name=&text=&exclude=: up to five live items of the types
     * most like what is being written, best first, without another person's 작성중. At least one type.
     */
    @GetMapping("/api/projects/{p}/items/similar")
    List<SimilarItem> similar(UserPrincipal u, @PathVariable long p, @RequestParam(required = false) String types,
            @RequestParam(required = false) String name, @RequestParam(required = false) String text, @RequestParam(required = false) Long exclude) {
        Set<ItemType> only = parse(types);
        if (only.isEmpty()) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TYPE", "항목 유형을 하나 이상 고르세요.");
        return search.similar(p, only, name, text, exclude, u.id());
    }

    /**
     * GET /api/items/{id}/link-suggestions?type=REQ_ITEM&dir=out&other=SCREEN: up to eight likely other ends of the item's
     * {@code type} link to an item of type {@code other}, best first; {@code dir=in} when the item is the link's to end.
     */
    @GetMapping("/api/items/{id}/link-suggestions")
    List<LinkSuggestion> linkSuggestions(@PathVariable long id, @RequestParam String type, @RequestParam(defaultValue = "out") String dir,
            @RequestParam String other) {
        if (!dir.equals("out") && !dir.equals("in")) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "dir는 out이나 in입니다.");
        LinkType link;
        try {
            link = LinkType.valueOf(type);
        } catch (IllegalArgumentException e) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TYPE", "알 수 없는 연결 종류입니다: " + type);
        }
        Set<ItemType> end = parse(other);
        if (end.size() != 1) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TYPE", "항목 유형을 하나 고르세요.");
        return search.linkSuggestions(id, link, dir.equals("out"), end.iterator().next());
    }

    private static Set<ItemType> parse(String types) {
        Set<ItemType> out = EnumSet.noneOf(ItemType.class);
        if (types == null) return out;
        for (String t : types.split(",")) {
            if (t.isBlank()) continue;
            try {
                out.add(ItemType.valueOf(t.strip()));
            } catch (IllegalArgumentException e) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TYPE", "알 수 없는 항목 유형입니다: " + t.strip());
            }
        }
        return out;
    }
}
