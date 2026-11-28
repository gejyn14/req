package req.search;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.common.ApiException;
import req.common.Josa;
import req.meta.ItemType;
import req.meta.LinkType;

/**
 * Substring search over live items (code, name and text fields, through {@code item.search_text}) and live comments.
 * Everyone who is signed in may search (spec 6.13). Items order by a short code's padded forms ({@link #padded}), then
 * exact code, then code prefix, then (three or more
 * characters) closeness of the text, then code. Three or more characters use the pg_trgm GIN indexes; one or two
 * characters cannot, so they skip closeness, which would be worked out for every match, and take each part of that order
 * in code order up to the limit ({@link SearchRepository#shortItems}). So does a query more than {@link #SCORED_MATCHES}
 * items match (an item picker's first syllables), with the matching names nearest it between the code prefix and the
 * rest ({@link SearchRepository#nearNames}): the best match is not lost behind a thousand codes. The queries run in one
 * read-only transaction that
 * plans them for the text at hand (see {@link SearchRepository#planForTheseValues}).
 */
@Service
public class SearchService {

    public static final int DEFAULT_LIMIT = 50;
    public static final int MAX_LIMIT = 200;
    /** Queries shorter than this (in characters) order by code alone. */
    static final int SHORT = 3;
    /**
     * A query more live items match than this orders by code alone too: scoring every match's closeness sorted the 46,000
     * matches of 계좌별 in 210 ms on the 50,000-item seed (docs/perf/phase3.md, 멘션), and so many are alike anyway.
     */
    static final int SCORED_MATCHES = 1_000;

    private final SearchRepository repo;
    private final TransactionTemplate tx;

    SearchService(SearchRepository repo, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.tx = new TransactionTemplate(txManager);
        this.tx.setReadOnly(true);
    }

    private record Rows(List<SearchRepository.ItemRow> lead, List<SearchRepository.ItemRow> items, List<SearchRepository.CommentRow> comments) {}

    public SearchResult search(long projectId, String q, Set<ItemType> types, int limit) {
        return search(projectId, q, types, limit, true);
    }

    /** {@code withComments=false} skips the comment search (the link picker only wants items). */
    public SearchResult search(long projectId, String q, Set<ItemType> types, int limit, boolean withComments) {
        return search(projectId, q, types, limit, withComments, Set.of(), 0);
    }

    /**
     * With up to {@code first} hits of the {@code lead} types before the rest (the top bar's 요구사항 first), found in the
     * same transaction; a hit is listed once.
     */
    public SearchResult search(long projectId, String q, Set<ItemType> types, int limit, boolean withComments, Set<ItemType> lead, int first) {
        String text = q == null ? "" : q.strip().toLowerCase(Locale.ROOT);
        if (text.isEmpty()) return SearchResult.EMPTY;
        int n = limit <= 0 ? DEFAULT_LIMIT : Math.min(limit, MAX_LIMIT);
        Set<ItemType> only = types == null ? Set.of() : types;
        String escaped = escape(text);
        String like = "%" + escaped + "%";

        boolean brief = text.codePointCount(0, text.length()) < SHORT;
        List<String> padded = padded(text);
        int leading = lead.isEmpty() ? 0 : Math.min(Math.max(first, 0), n);
        Rows rows = tx.execute(s -> {
            repo.planForTheseValues();
            List<SearchRepository.ItemRow> ahead = leading == 0 ? List.of() : itemRows(projectId, text, escaped, like, brief, padded, lead, leading);
            return new Rows(ahead, itemRows(projectId, text, escaped, like, brief, padded, only, n),
                    withComments ? repo.comments(projectId, like, only, n) : List.of());
        });
        List<ItemHit> items = new ArrayList<>();
        Set<Long> seen = new HashSet<>();
        for (SearchRepository.ItemRow r : rows.lead()) {
            if (items.size() < leading && seen.add(r.item().id())) items.add(new ItemHit(r.item(), r.parentCode(), itemSnippet(r, text)));
        }
        int cap = items.size() + n;
        for (SearchRepository.ItemRow r : rows.items()) {
            if (items.size() < cap && seen.add(r.item().id())) items.add(new ItemHit(r.item(), r.parentCode(), itemSnippet(r, text)));
        }
        List<CommentHit> comments = new ArrayList<>();
        for (SearchRepository.CommentRow r : rows.comments()) {
            int at = Snippets.indexOutsideMentions(r.body(), text);
            comments.add(new CommentHit(r.id(), r.threadId(), r.item(), r.parentCode(),
                    Snippets.aroundKeepingMentions(r.body(), at, text.length())));
        }
        return new SearchResult(items, comments, List.of());
    }

    private List<SearchRepository.ItemRow> itemRows(long projectId, String text, String escaped, String like, boolean brief, List<String> padded,
            Set<ItemType> only, int n) {
        boolean byCode = brief || repo.matchesMoreThan(projectId, like, only, SCORED_MATCHES);
        List<SearchRepository.ItemRow> found = new ArrayList<>(repo.byCodes(projectId, padded, only));
        found.addAll(byCode ? repo.shortItems(projectId, like, text, escaped + "%", brief ? null : text, only, n)
                : repo.items(projectId, like, text, escaped + "%", text, only, n));
        return found;
    }

    private static final Pattern SHORT_CODE = Pattern.compile("(.+-)(\\d{1,7})");

    /**
     * A code typed without its zeros (pgm-9): the codes it stands for, its number padded to each width up to the 8 digits a
     * code is numbered in (CodeGenerator pads to 4), so PGM-0009 is found first, as its exact code would be.
     */
    static List<String> padded(String text) {
        Matcher m = SHORT_CODE.matcher(text);
        if (!m.matches()) return List.of();
        List<String> out = new ArrayList<>();
        for (int width = m.group(2).length() + 1; width <= 8; width++) out.add(m.group(1) + "0".repeat(width - m.group(2).length()) + m.group(2));
        return out;
    }

    /** The most {@link #similar} gives. */
    static final int SIMILAR_LIMIT = 5;
    /** What of the name and the text is compared, in characters; the rest is left out. */
    static final int NAME_MAX = 200;
    static final int TEXT_MAX = 500;
    /** Fewer characters (spaces aside) in the name and the text together find nothing. */
    static final int SIMILAR_MIN = 3;
    /** A closeness below this is noise (docs/perf/phase3.md). */
    static final double SIMILAR_FLOOR = 0.15;

    /**
     * The live items of the types most like a requirement being written: its name and its text (the body's plain
     * text), each cut to its first {@link #NAME_MAX} or {@link #TEXT_MAX} characters. The name is compared with each
     * item's name, and the name and text together with the item's search text, and the two closenesses averaged:
     * compared whole, a body that grows brings first the requirements written in the same words about another subject
     * (docs/perf/phase3.md). {@code exclude} is the item being written. Another person's 작성중 is left out.
     */
    public List<SimilarItem> similar(long projectId, Set<ItemType> types, String name, String text, Long exclude, long viewer) {
        String n = cut(name, NAME_MAX);
        String t = cut(text, TEXT_MAX);
        if ((n + t).codePoints().filter(c -> !Character.isWhitespace(c)).count() < SIMILAR_MIN) return List.of();
        String whole = n.isEmpty() ? t : t.isEmpty() ? n : n + "\n" + t;
        List<SimilarItem> best = tx.execute(s -> repo.similar(projectId, types, n, whole, exclude == null ? 0 : exclude, viewer, SIMILAR_LIMIT));
        return best.stream().filter(x -> x.score() >= SIMILAR_FLOOR).toList();
    }

    /** The most {@link #linkSuggestions} gives. */
    static final int SUGGESTION_LIMIT = 8;

    /**
     * The likeliest other ends of a {@code type} link of the item to an item of type {@code other}, the item at the
     * link's from end when {@code out}: candidates by V1's measure of the item's name and text (its content or
     * description), with the boosts of {@link LinkRanking#WEIGHTS}. 404 for an item that is not live, 400
     * LINK_TYPE_MISMATCH for a pair the link cannot join; nothing when the item already has all of this link it may.
     */
    public List<LinkSuggestion> linkSuggestions(long itemId, LinkType type, boolean out, ItemType other) {
        return LinkRanking.rank(linkCandidates(itemId, type, out, other), LinkRanking.WEIGHTS, SUGGESTION_LIMIT);
    }

    /** What {@link #linkSuggestions} ranks: the name is cut as V1 cuts it, and without one the text's start looks the names up. */
    List<LinkRanking.Candidate> linkCandidates(long itemId, LinkType type, boolean out, ItemType other) {
        return tx.execute(s -> {
            SearchRepository.Subject x = repo.subject(itemId)
                    .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "항목을 찾을 수 없습니다."));
            if (!(out ? type.allows(x.type(), other) : type.allows(other, x.type())) && !(type.lateral() && type.allows(other, x.type()))) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "LINK_TYPE_MISMATCH",
                        Josa.with(x.type().label()) + " " + other.label() + " 사이에는 '" + type.forwardLabel() + "' 연결을 만들 수 없습니다.");
            }
            Integer max = type.maxIncomingPerTarget();
            if (!out && max != null && repo.incoming(type, itemId) >= max) return List.<LinkRanking.Candidate>of();
            String name = cut(x.name(), NAME_MAX);
            String text = cut(x.text(), TEXT_MAX);
            String whole = name.isEmpty() ? text : text.isEmpty() ? name : name + "\n" + text;
            boolean enough = whole.codePoints().filter(c -> !Character.isWhitespace(c)).count() >= SIMILAR_MIN;
            String key = !enough ? "" : name.isEmpty() ? cut(text, NAME_MAX) : name;
            return repo.linkCandidates(x, type, out, other, key, name, whole);
        });
    }

    private static String cut(String s, int max) {
        String t = s == null ? "" : s.strip();
        return t.codePointCount(0, t.length()) <= max ? t : t.substring(0, t.offsetByCodePoints(0, max)).strip();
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
