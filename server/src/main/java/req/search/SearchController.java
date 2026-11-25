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
import req.meta.ItemType;

/** GET /api/projects/{p}/search?q=&types=SCREEN,PROGRAM&limit=&comments=false, for every signed-in role. */
@RestController
public class SearchController {

    private final SearchService search;

    public SearchController(SearchService search) {
        this.search = search;
    }

    @GetMapping("/api/projects/{p}/search")
    SearchResult search(@PathVariable long p, @RequestParam(defaultValue = "") String q, @RequestParam(required = false) String types,
            @RequestParam(defaultValue = "" + SearchService.DEFAULT_LIMIT) int limit, @RequestParam(defaultValue = "true") boolean comments) {
        return search.search(p, q, parse(types), limit, comments);
    }

    /**
     * GET /api/projects/{p}/items/similar?types=BIZ_REQ,BA_REQ&name=&text=&exclude=: up to five live items of the types
     * most like what is being written, best first. At least one type.
     */
    @GetMapping("/api/projects/{p}/items/similar")
    List<SimilarItem> similar(@PathVariable long p, @RequestParam(required = false) String types, @RequestParam(required = false) String name,
            @RequestParam(required = false) String text, @RequestParam(required = false) Long exclude) {
        Set<ItemType> only = parse(types);
        if (only.isEmpty()) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TYPE", "항목 유형을 하나 이상 고르세요.");
        return search.similar(p, only, name, text, exclude);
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
