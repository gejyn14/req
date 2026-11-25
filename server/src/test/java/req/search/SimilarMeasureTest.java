package req.search;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.ToDoubleFunction;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.ItemService;
import req.item.NewItem;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.RequirementCorpus;
import req.support.RequirementCorpus.Req;

/**
 * How well each pg_trgm measure finds a requirement's near-duplicates while a 현업 writes it: the synthetic corpus in a
 * project of its own, then for each query (at its name, at its name and first sentence, and whole) every requirement's
 * {@code similarity}, {@code word_similarity} and {@code strict_word_similarity} to it. Prints SIMILAR_MEASURE lines:
 * the share of queries with a duplicate in the top 3, with all of them there, the mean reciprocal rank, and at each
 * threshold how many duplicates pass and how often a query on a topic nobody wrote finds anything. Only with
 * SIMILAR_MEASURE=1.
 */
@EnabledIfEnvironmentVariable(named = "SIMILAR_MEASURE", matches = "1")
class SimilarMeasureTest extends IntegrationTest {

    @Autowired ProjectService projects;
    @Autowired ItemService items;
    @Autowired UserDirectory directory;

    private record Scored(long id, int topic, double sim, double word, double strict, double name, double nameWord) {}

    /** {@code pool} > 0: only the requirements with the closest names, that many, are ranked (a nearest-name index first). */
    private record Measure(String name, ToDoubleFunction<Scored> score, int pool) {

        Measure(String name, ToDoubleFunction<Scored> score) {
            this(name, score, 0);
        }
    }

    private static final ToDoubleFunction<Scored> BLEND = s -> 0.5 * s.name() + 0.5 * s.sim();

    private static final List<Measure> MEASURES = List.of(
            new Measure("similarity", Scored::sim),
            new Measure("word_similarity", Scored::word),
            new Measure("strict_word_similarity", Scored::strict),
            new Measure("name similarity", Scored::name),
            new Measure("name word_similarity", Scored::nameWord),
            new Measure("0.5 name + 0.5 text", BLEND),
            new Measure("0.7 name + 0.3 text", s -> 0.7 * s.name() + 0.3 * s.sim()),
            new Measure("max(name, text)", s -> Math.max(s.name(), s.sim())),
            new Measure("0.5/0.5 of 20 by name", BLEND, 20),
            new Measure("0.5/0.5 of 50 by name", BLEND, 50),
            new Measure("0.5/0.5 of 100 by name", BLEND, 100));

    private static final double[] THRESHOLDS = {0.15, 0.2, 0.3, 0.4};

    @Test
    void measure() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("SM" + UUID.randomUUID().toString().substring(0, 6).toUpperCase(), "유사 측정", null);
        long biz = projects.createBiz(p, "SM1", "측정 업무").id();
        RequirementCorpus.Corpus c = new RequirementCorpus(11).corpus(60, 30);
        Map<Long, Integer> topicOf = new LinkedHashMap<>();
        for (int from = 0; from < c.existing().size(); from += 200) {
            List<Req> part = c.existing().subList(from, Math.min(from + 200, c.existing().size()));
            List<NewItem> creates = part.stream()
                    .map(r -> new NewItem(r.type(), null, null, Map.<String, Object>of("name", r.name(), "biz", biz, "fields.content", r.body())))
                    .toList();
            List<Long> ids = items.apply(admin, p, new Batch(creates, List.of(), List.of(), List.of(), List.of())).createdIds();
            for (int k = 0; k < part.size(); k++) topicOf.put(ids.get(k), part.get(k).topic());
        }
        jdbc.sql("analyze item").update();
        Map<Integer, Integer> dupCount = new LinkedHashMap<>();
        topicOf.values().forEach(t -> dupCount.merge(t, 1, Integer::sum));

        List<String> out = new ArrayList<>();
        out.add("SIMILAR_MEASURE corpus: %d requirements, %d queries with 2-3 duplicates, %d on a topic nobody wrote"
                .formatted(c.existing().size(), c.queries().size(), c.novel().size()));
        Map<String, java.util.function.Function<Req, String>> stages = new LinkedHashMap<>();
        stages.put("name", Req::name);
        stages.put("opening", Req::opening);
        stages.put("whole", Req::text);
        for (var stage : stages.entrySet()) {
            List<List<Scored>> dupRuns = c.queries().stream().map(q -> scores(p, q.name(), stage.getValue().apply(q), topicOf)).toList();
            List<List<Scored>> novelRuns = c.novel().stream().map(q -> scores(p, q.name(), stage.getValue().apply(q), topicOf)).toList();
            for (Measure m : MEASURES) {
                int any = 0;
                int all = 0;
                double rr = 0;
                for (int k = 0; k < dupRuns.size(); k++) {
                    int topic = c.queries().get(k).topic();
                    List<Scored> ranked = ranked(dupRuns.get(k), m);
                    long inTop3 = ranked.stream().limit(3).filter(s -> s.topic() == topic).count();
                    if (inTop3 > 0) any++;
                    if (inTop3 == Math.min(3, dupCount.get(topic))) all++;
                    for (int r = 0; r < ranked.size(); r++) {
                        if (ranked.get(r).topic() == topic) {
                            rr += 1.0 / (r + 1);
                            break;
                        }
                    }
                }
                out.add("SIMILAR_MEASURE %-7s %-22s top3 any=%.2f all=%.2f mrr=%.2f".formatted(stage.getKey(), m.name(),
                        any / (double) dupRuns.size(), all / (double) dupRuns.size(), rr / dupRuns.size()));
                for (double t : THRESHOLDS) {
                    int passed = 0;
                    int dups = 0;
                    double shown = 0;
                    for (int k = 0; k < dupRuns.size(); k++) {
                        int topic = c.queries().get(k).topic();
                        List<Scored> kept = ranked(dupRuns.get(k), m).stream().filter(s -> m.score().applyAsDouble(s) > t).limit(5).toList();
                        passed += (int) kept.stream().filter(s -> s.topic() == topic).count();
                        dups += dupCount.get(topic);
                        shown += kept.size();
                    }
                    int alarms = 0;
                    for (List<Scored> run : novelRuns) if (ranked(run, m).stream().anyMatch(s -> m.score().applyAsDouble(s) > t)) alarms++;
                    out.add("SIMILAR_MEASURE %-7s %-22s   > %.2f: duplicates shown %.2f, rows shown %.1f, novel with rows %.2f".formatted(
                            stage.getKey(), m.name(), t, passed / (double) dups, shown / dupRuns.size(), alarms / (double) novelRuns.size()));
                }
            }
        }
        out.forEach(System.out::println);
        assertThat(out).isNotEmpty();
    }

    private static List<Scored> ranked(List<Scored> run, Measure m) {
        List<Scored> pool = m.pool() == 0 ? run
                : run.stream().sorted(Comparator.comparingDouble((Scored s) -> -s.name()).thenComparingLong(Scored::id)).limit(m.pool()).toList();
        return pool.stream().sorted(Comparator.comparingDouble((Scored s) -> -m.score().applyAsDouble(s)).thenComparingLong(Scored::id)).toList();
    }

    private List<Scored> scores(long p, String name, String text, Map<Long, Integer> topicOf) {
        String q = text.toLowerCase(Locale.ROOT);
        String n = name.toLowerCase(Locale.ROOT);
        return jdbc.sql("""
                select i.id, similarity(i.search_text, ?) as sim, word_similarity(?, i.search_text) as word,
                  strict_word_similarity(?, i.search_text) as strict, similarity(lower(i.name), ?) as name,
                  word_similarity(?, lower(i.name)) as name_word
                from item i where i.project_id = ? and i.item_type in ('BIZ_REQ', 'BA_REQ') and i.deleted_at is null""")
                .param(q).param(q).param(q).param(n).param(n).param(p)
                .query((rs, k) -> new Scored(rs.getLong("id"), topicOf.get(rs.getLong("id")), rs.getDouble("sim"), rs.getDouble("word"),
                        rs.getDouble("strict"), rs.getDouble("name"), rs.getDouble("name_word")))
                .list();
    }
}
