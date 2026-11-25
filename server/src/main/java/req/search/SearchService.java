package req.search;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.meta.ItemType;

/**
 * Substring search over live items (code, name and text fields, through {@code item.search_text}) and live comments.
 * Everyone who is signed in may search (spec 6.13). Items order by exact code, then code prefix, then (three or more
 * characters) closeness of the text, then code. Three or more characters use the pg_trgm GIN indexes; one or two
 * characters cannot, so they skip closeness, which would be worked out for every match, and take each part of that order
 * in code order up to the limit ({@link SearchRepository#shortItems}); their comments come from the project's own,
 * newest first, up to the limit ({@link SearchRepository#shortCommentSql}). The queries run in one read-only
 * transaction that plans them for the text at hand (see {@link SearchRepository#planForTheseValues}).
 */
@Service
public class SearchService {

    public static final int DEFAULT_LIMIT = 50;
    public static final int MAX_LIMIT = 200;
    /** Queries shorter than this (in characters) order by code alone. */
    static final int SHORT = 3;

    private final SearchRepository repo;
    private final TransactionTemplate tx;

    SearchService(SearchRepository repo, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.tx = new TransactionTemplate(txManager);
        this.tx.setReadOnly(true);
    }

    private record Rows(List<SearchRepository.ItemRow> items, List<SearchRepository.CommentRow> comments) {}

    public SearchResult search(long projectId, String q, Set<ItemType> types, int limit) {
        return search(projectId, q, types, limit, true);
    }

    /** {@code withComments=false} skips the comment search (the link picker only wants items). */
    public SearchResult search(long projectId, String q, Set<ItemType> types, int limit, boolean withComments) {
        String text = q == null ? "" : q.strip().toLowerCase(Locale.ROOT);
        if (text.isEmpty()) return SearchResult.EMPTY;
        int n = limit <= 0 ? DEFAULT_LIMIT : Math.min(limit, MAX_LIMIT);
        Set<ItemType> only = types == null ? Set.of() : types;
        String escaped = escape(text);
        String like = "%" + escaped + "%";

        boolean brief = text.codePointCount(0, text.length()) < SHORT;
        Rows rows = tx.execute(s -> {
            repo.planForTheseValues();
            var found = brief ? repo.shortItems(projectId, like, text, escaped + "%", only, n) : repo.items(projectId, like, text, escaped + "%", text,
                    only, n);
            if (!withComments) return new Rows(found, List.of());
            return new Rows(found, brief ? repo.shortComments(projectId, like, only, n) : repo.comments(projectId, like, only, n));
        });
        List<ItemHit> items = new ArrayList<>();
        for (SearchRepository.ItemRow r : rows.items()) items.add(new ItemHit(r.item(), r.parentCode(), itemSnippet(r, text)));
        List<CommentHit> comments = new ArrayList<>();
        for (SearchRepository.CommentRow r : rows.comments()) {
            int at = Snippets.indexOutsideMentions(r.body(), text);
            comments.add(new CommentHit(r.id(), r.threadId(), r.item(), r.parentCode(),
                    Snippets.aroundKeepingMentions(r.body(), at, text.length())));
        }
        return new SearchResult(items, comments);
    }

    /** Backslash, percent and underscore stand for themselves. */
    static String escape(String s) {
        return s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
    }

    /** The first of code, name and the text fields that holds the query; the whole search text when only the join of fields does. */
    private String itemSnippet(SearchRepository.ItemRow r, String q) {
        List<String> candidates = new ArrayList<>();
        candidates.add(r.item().code());
        candidates.add(r.name());
        candidates.addAll(repo.fieldTexts(r.fieldsJson()));
        for (String c : candidates) {
            int at = Snippets.indexOf(c, q);
            if (at >= 0) return Snippets.around(c, at, q.length());
        }
        return Snippets.around(r.searchText(), Snippets.indexOf(r.searchText(), q), q.length());
    }
}
