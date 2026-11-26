package req.search;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.ItemService;
import req.project.ProjectService;
import req.search.LinkRanking.Candidate;
import req.search.LinkRanking.Weights;
import req.support.IntegrationTest;
import req.support.LinkCorpus;
import req.support.LinkCorpus.Query;

/**
 * How often 연결 추가 puts a true other end in its top 3 and top 8, by text alone and with each boost, on {@link LinkCorpus}
 * (seeds 7, 11 and 13 together). Prints LINK_MEASURE lines per weighting, and per pair of types for the chosen weights.
 * Only with LINK_MEASURE=1.
 */
@EnabledIfEnvironmentVariable(named = "LINK_MEASURE", matches = "1")
class LinkSuggestMeasureTest extends IntegrationTest {

    private static final long[] SEEDS = {7, 11, 13};

    @Autowired ProjectService projects;
    @Autowired ItemService items;
    @Autowired UserDirectory directory;
    @Autowired SearchService search;

    /** One query of one seed's corpus: its true ends and what the query found, by id. */
    record Asked(String pair, List<Long> truth, List<Candidate> found) {}

    /** Share of queries with a true end in the top 3 and in the top 8, and of their true ends (up to 8) found in the top 8. */
    record Score(int n, double top3, double top8, double recall8) {}

    static Score score(List<Asked> asked, Weights w) {
        int hit3 = 0;
        int hit8 = 0;
        double recall = 0;
        for (Asked a : asked) {
            List<Long> ranked = LinkRanking.rank(a.found(), w, SearchService.SUGGESTION_LIMIT).stream().map(s -> s.item().id()).toList();
            if (ranked.subList(0, Math.min(3, ranked.size())).stream().anyMatch(a.truth()::contains)) hit3++;
            if (ranked.stream().anyMatch(a.truth()::contains)) hit8++;
            recall += (double) ranked.stream().filter(a.truth()::contains).count() / Math.min(a.truth().size(), SearchService.SUGGESTION_LIMIT);
        }
        int n = asked.size();
        return new Score(n, (double) hit3 / n, (double) hit8 / n, recall / n);
    }

    @Test
    void measure() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        List<Asked> asked = new ArrayList<>();
        for (long seed : SEEDS) {
            long p = projects.createProject("LM" + UUID.randomUUID().toString().substring(0, 6).toUpperCase(), "연결 추천 측정 " + seed, null);
            LinkCorpus.Corpus c = new LinkCorpus(seed).corpus(140, 4, 40, 0.6);
            Map<String, Long> ids = LinkCorpus.write(c, items, projects, jdbc, admin, p, "LM");
            System.out.printf("LINK_MEASURE corpus seed=%d items=%d links=%d made=%d queries=%d%n", seed, c.nodes().size(), c.edges().size(),
                    c.edges().stream().filter(LinkCorpus.Edge::made).count(), c.queries().size());
            for (Query q : c.queries()) {
                asked.add(new Asked(q.pair(), q.truth().stream().map(ids::get).toList(),
                        search.linkCandidates(ids.get(q.subject()), q.type(), q.out(), q.other())));
            }
        }

        Map<String, Weights> variants = new LinkedHashMap<>();
        variants.put("text", new Weights(0, 0));
        for (double b : new double[] {0.05, 0.1, 0.2, 0.3}) variants.put("text + biz " + b, new Weights(b, 0));
        for (double nb : new double[] {0.05, 0.1, 0.2, 0.3, 0.5}) variants.put("text + neighbour " + nb, new Weights(0, nb));
        for (double b : new double[] {0.05, 0.1, 0.2}) {
            for (double nb : new double[] {0.1, 0.2, 0.3, 0.5}) variants.put("text + biz " + b + " + neighbour " + nb, new Weights(b, nb));
        }
        variants.forEach((label, w) -> print(label, "all", score(asked, w)));

        Map<String, Weights> chosen = new LinkedHashMap<>();
        chosen.put("text", new Weights(0, 0));
        chosen.put("text + biz", new Weights(LinkRanking.WEIGHTS.biz(), 0));
        chosen.put("text + neighbour", new Weights(0, LinkRanking.WEIGHTS.neighbour()));
        chosen.put("text + both (WEIGHTS)", LinkRanking.WEIGHTS);
        List<String> pairs = asked.stream().map(Asked::pair).distinct().toList();
        chosen.forEach((label, w) -> {
            for (String pair : pairs) print(label, pair, score(asked.stream().filter(a -> a.pair().equals(pair)).toList(), w));
        });
        assertThat(asked).isNotEmpty();
    }

    private static void print(String label, String pair, Score s) {
        System.out.printf("LINK_MEASURE %-36s | %s n=%d top3=%.2f top8=%.2f recall8=%.2f%n", label, pair, s.n(), s.top3(), s.top8(), s.recall8());
    }
}
