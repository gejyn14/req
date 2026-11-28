package req.search;

import java.util.List;

/** What a search found: items and comments, each best first, and the items whose document holds the text when asked for. */
public record SearchResult(List<ItemHit> items, List<CommentHit> comments, List<ItemHit> documents) {
    static final SearchResult EMPTY = new SearchResult(List.of(), List.of(), List.of());

    SearchResult withDocuments(List<ItemHit> documents) {
        return new SearchResult(items, comments, documents);
    }
}
