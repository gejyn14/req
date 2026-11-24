package req.search;

import java.util.EnumSet;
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
