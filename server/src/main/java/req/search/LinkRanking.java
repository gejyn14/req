package req.search;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import req.link.ItemRef;
import req.search.LinkSuggestion.Why;

/** How 연결 추가 orders the candidates the query found: pure, so the measure can try other weights on the same rows. */
final class LinkRanking {

    private LinkRanking() {}

    /**
     * A possible other end. {@code text}: V1's closeness of the item's name and text to it, 0 to 1
     * ({@link SearchRepository#linkCandidatesSql}); {@code sameBiz}: in the item's 업무; {@code via}: how many of the item's
     * neighbours it is linked to; {@code mentioned}: a body of the item mentions it, or its body mentions the item.
     */
    record Candidate(ItemRef item, double text, boolean sameBiz, int via, boolean mentioned) {}

    /** What each boost adds to the text closeness; 0 leaves it out, and its reason with it. */
    record Weights(double biz, double neighbour) {}

    /** Measured on the synthetic corpus (docs/perf/phase3.md, 연결 추천). */
    static final Weights WEIGHTS = new Weights(0.1, 0.2);

    /**
     * The best {@code limit}: the mentioned first (the writer named them, so they are the likeliest), then by score, then
     * the newest. A candidate stays when it is mentioned, its text is close enough ({@link SearchService#SIMILAR_FLOOR})
     * or a neighbour links it; the 업무 alone brings nothing in.
     */
    static List<LinkSuggestion> rank(List<Candidate> candidates, Weights w, int limit) {
        List<LinkSuggestion> out = new ArrayList<>();
        for (Candidate c : candidates) {
            boolean name = c.text() >= SearchService.SIMILAR_FLOOR;
            boolean neighbour = w.neighbour() > 0 && c.via() > 0;
            if (!c.mentioned() && !name && !neighbour) continue;
            boolean biz = w.biz() > 0 && c.sameBiz();
            List<Why> why = new ArrayList<>();
            if (c.mentioned()) why.add(Why.MENTION);
            if (name) why.add(Why.NAME);
            if (biz) why.add(Why.SAME_BIZ);
            if (neighbour) why.add(Why.NEIGHBOUR);
            out.add(new LinkSuggestion(c.item(), c.text() + (biz ? w.biz() : 0) + (neighbour ? w.neighbour() : 0), List.copyOf(why)));
        }
        out.sort(Comparator.comparing((LinkSuggestion s) -> !s.why().contains(Why.MENTION)).thenComparing(Comparator.comparingDouble(
                LinkSuggestion::score).reversed()).thenComparing(s -> -s.item().id()));
        return out.size() <= limit ? out : List.copyOf(out.subList(0, limit));
    }
}
