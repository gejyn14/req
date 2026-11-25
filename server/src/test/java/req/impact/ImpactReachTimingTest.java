package req.impact;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.ToIntFunction;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.template.TemplateService;

/**
 * Step 0 of 영향확인 (O7): how far one change's flags reach on U1's 50,050-item project, at one hop, two hops and
 * unbounded, with P4a's source rule (only requirements and 신규 or 변경 산출물 raise flags). Every eligible top-level source
 * is walked two hops deep; the 20 widest of them, every 20th BA 요구사항 and 25 each of the 신규/변경 테이블 and 프로그램 are
 * also walked to the end. For each it reports the items flagged and the most any one owner gets. Prints IMPACT_REACH
 * lines. Minutes long: only with IMPORT_TIMING_50K=1.
 *
 * <p>The walk: GOAL_REQ, REFINES, REQ_ITEM, MAPS and TESTS forward, USES backward, ERD_REL not at all, each step to a live
 * item. A child reached is flagged and the walk goes on from its parent at the same depth, which is not flagged for it
 * (O3); a child source walks from its parent. A step between a child and its parent is not a hop.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class ImpactReachTimingTest extends IntegrationTest {

    private static final String FORWARD = "('GOAL_REQ','REFINES','REQ_ITEM','MAPS','TESTS')";
    private static final String STEP = """
                cross join lateral (
                    select l.to_id as next from link l where l.from_id = w.id and l.link_type in %s
                    union all
                    select l.from_id from link l where l.to_id = w.id and l.link_type = 'USES') x
                join item i on i.id = x.next and i.deleted_at is null
                cross join lateral (values (i.id, true), (i.parent_id, false)) n(id, flagged)""".formatted(FORWARD);
    /** One source two hops deep: flagged within one hop, within two; the most one owner gets of each; owners touched by each. */
    private static final String TWO_HOPS = """
            with recursive start as (select coalesce((select parent_id from item where id = ?), ?) as id),
            walk(id, flagged, depth) as (
                select id, false, 0 from start
              union
                select n.id, n.flagged, w.depth + 1 from walk w
            %s
                where n.id is not null and w.depth < 2),
            flagged as (select id, min(depth) as d from walk where flagged and id <> (select id from start) group by id),
            owners as (select i.owner_id, count(*) filter (where f.d <= 1) as n1, count(*) as n2 from flagged f join item i on i.id = f.id
                       where i.owner_id is not null group by i.owner_id)
            select (select count(*) filter (where d <= 1) from flagged), (select count(*) from flagged),
                   (select coalesce(max(n1), 0) from owners), (select coalesce(max(n2), 0) from owners),
                   (select count(*) filter (where n1 > 0) from owners), (select count(*) from owners)""".formatted(STEP);
    /** One source to the end of every link (U1's closure): flagged, the most one owner gets, owners touched. */
    private static final String UNBOUNDED = """
            with recursive start as (select coalesce((select parent_id from item where id = ?), ?) as id),
            walk(id, flagged) as (
                select id, false from start
              union
                select n.id, n.flagged from walk w
            %s
                where n.id is not null),
            flagged as (select distinct id from walk where flagged and id <> (select id from start)),
            owners as (select i.owner_id, count(*) as n from flagged f join item i on i.id = f.id where i.owner_id is not null group by i.owner_id)
            select (select count(*) from flagged), (select coalesce(max(n), 0) from owners), (select count(*) from owners)""".formatted(STEP);
    /** P4a: the top-level items whose content change raises flags. */
    private static final String ELIGIBLE = """
            select i.id, i.item_type, i.code from item i
            where i.project_id = ? and i.parent_id is null and i.deleted_at is null
              and (i.item_type in ('GOAL','BIZ_REQ','BA_REQ') or i.origin = 'NEW'
                   or exists (select 1 from link l join item b on b.id = l.from_id
                              where l.link_type = 'REQ_ITEM' and l.to_id = i.id and b.deleted_at is null))
            order by i.id""";

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired DataSource dataSource;

    private final List<String> out = new ArrayList<>();

    /** One source's reach: flagged at one hop, two hops and unbounded (-1: not walked), and the most one owner gets of each. */
    private static final class Reach {
        final long id;
        final String type;
        final String code;
        int hop1, hop2, all = -1;
        int owner1, owner2, ownerAll = -1;
        int owners1, owners2, ownersAll = -1;
        double ms2;

        Reach(long id, String type, String code) {
            this.id = id;
            this.type = type;
            this.code = code;
        }
    }

    @Test
    void reachOfOneChange() throws SQLException {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("IR" + UUID.randomUUID().toString().substring(0, 6), "영향 범위", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        try {
            seed.seed();
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();
            measure(p, seed);
        } finally {
            out.forEach(System.out::println);
            seed.delete();
        }
    }

    private void measure(long p, ProjectSeed seed) throws SQLException {
        var h = dataSource.unwrap(com.zaxxer.hikari.HikariDataSource.class);
        try (Connection c = DriverManager.getConnection(h.getJdbcUrl(), h.getUsername(), h.getPassword())) {
            try (Statement st = c.createStatement()) {
                st.execute("set statement_timeout = '300s'");
            }
            List<Reach> eligible = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement(ELIGIBLE)) {
                ps.setLong(1, p);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) eligible.add(new Reach(rs.getLong(1), rs.getString(2), rs.getString(3)));
                }
            }
            Map<String, Integer> byType = new LinkedHashMap<>();
            for (Reach r : eligible) byType.merge(r.type, 1, Integer::sum);
            out.add("IMPACT_REACH eligible top-level sources (P4a): %,d %s".formatted(eligible.size(), byType));

            long t0 = System.nanoTime();
            try (PreparedStatement ps = c.prepareStatement(TWO_HOPS)) {
                for (Reach r : eligible) twoHops(ps, r);
            }
            out.add("IMPACT_REACH two-hop walk of every eligible source: %,d ms in all".formatted((System.nanoTime() - t0) / 1_000_000));
            double[] ms = eligible.stream().mapToDouble(r -> r.ms2).sorted().toArray();
            out.add("IMPACT_REACH two-hop statement time per source: p50 %.1f ms, p95 %.1f ms, max %.1f ms".formatted(ms[ms.length / 2],
                    ms[(int) Math.ceil(0.95 * ms.length) - 1], ms[ms.length - 1]));
            distribution("every eligible source", eligible);
            for (String type : byType.keySet()) distribution("eligible " + type, eligible.stream().filter(r -> r.type.equals(type)).toList());

            List<Reach> widest = eligible.stream().sorted(Comparator.comparingInt((Reach r) -> r.hop2).reversed()).limit(20).toList();
            List<Reach> bas = new ArrayList<>();
            Map<Long, Reach> byId = new LinkedHashMap<>();
            for (Reach r : eligible) byId.put(r.id, r);
            List<Long> allBa = seed.ids(ItemType.BA_REQ);
            for (int i = 0; i < 50; i++) bas.add(byId.get(allBa.get(i * 20)));
            List<Reach> tables = spaced(eligible.stream().filter(r -> r.type.equals("TABLE")).toList(), 25);
            List<Reach> programs = spaced(eligible.stream().filter(r -> r.type.equals("PROGRAM")).toList(), 25);
            try (PreparedStatement ps = c.prepareStatement(UNBOUNDED)) {
                for (List<Reach> group : List.of(widest, bas, tables, programs)) for (Reach r : group) if (r.all < 0) unbounded(ps, r);
            }
            for (Reach r : widest) {
                out.add("IMPACT_REACH widest %s %s: 1 hop %,d, 2 hops %,d, unbounded %,d; one owner gets at most %,d / %,d / %,d of %,d / %,d / %,d owners; %.1f ms"
                        .formatted(r.type, r.code, r.hop1, r.hop2, r.all, r.owner1, r.owner2, r.ownerAll, r.owners1, r.owners2, r.ownersAll, r.ms2));
            }
            List<Long> hubs = seed.ids(ItemType.TABLE).subList(0, ProjectSeed.HUB_USERS.length);
            for (long hub : hubs) {
                Reach r = byId.get(hub);
                String code = jdbc.sql("select code from item where id = ?").param(hub).query(String.class).single();
                out.add(r == null ? "IMPACT_REACH hub %s: 현행, raises no flag".formatted(code)
                        : "IMPACT_REACH hub %s: eligible, 1 hop %,d, 2 hops %,d".formatted(code, r.hop1, r.hop2));
            }
            sample("every 20th BA 요구사항 (50)", bas);
            sample("25 신규/변경 테이블", tables);
            sample("25 신규/변경 프로그램", programs);
            List<Reach> both = new ArrayList<>(tables);
            both.addAll(programs);
            sample("the 50 신규/변경 테이블 and 프로그램", both);
            int medianBa2 = percentile(bas, r -> r.hop2, 0.5);
            int max2 = eligible.stream().mapToInt(r -> r.hop2).max().orElse(0);
            boolean oneHop = medianBa2 > 200 || max2 > 2_000;
            out.add("IMPACT_REACH decision: median BA 요구사항 at two hops %,d (limit 200), widest source at two hops %,d (limit 2,000): %s"
                    .formatted(medianBa2, max2, oneHop ? "ONE HOP" : "TWO HOPS"));
        }
    }

    private static void twoHops(PreparedStatement ps, Reach r) throws SQLException {
        ps.setLong(1, r.id);
        ps.setLong(2, r.id);
        long s0 = System.nanoTime();
        try (ResultSet rs = ps.executeQuery()) {
            rs.next();
            r.hop1 = rs.getInt(1);
            r.hop2 = rs.getInt(2);
            r.owner1 = rs.getInt(3);
            r.owner2 = rs.getInt(4);
            r.owners1 = rs.getInt(5);
            r.owners2 = rs.getInt(6);
        }
        r.ms2 = (System.nanoTime() - s0) / 1e6;
    }

    private static void unbounded(PreparedStatement ps, Reach r) throws SQLException {
        ps.setLong(1, r.id);
        ps.setLong(2, r.id);
        try (ResultSet rs = ps.executeQuery()) {
            rs.next();
            r.all = rs.getInt(1);
            r.ownerAll = rs.getInt(2);
            r.ownersAll = rs.getInt(3);
        }
    }

    /** {@code n} of the list, evenly spaced. */
    private static List<Reach> spaced(List<Reach> list, int n) {
        List<Reach> s = new ArrayList<>();
        for (int i = 0; i < n && i < list.size(); i++) s.add(list.get(i * list.size() / n));
        return s;
    }

    private static int percentile(List<Reach> list, ToIntFunction<Reach> f, double q) {
        int[] a = list.stream().mapToInt(f).sorted().toArray();
        return a[Math.max(0, (int) Math.ceil(q * a.length) - 1)];
    }

    private void distribution(String what, List<Reach> list) {
        out.add(("IMPACT_REACH %s (%,d): 1 hop p50 %,d p90 %,d p99 %,d max %,d, %,d over 200, %,d over 2,000;"
                + " 2 hops p50 %,d p90 %,d p99 %,d max %,d, %,d over 200, %,d over 2,000;"
                + " one owner at most: 1 hop p50 %,d max %,d, 2 hops p50 %,d max %,d").formatted(what, list.size(),
                percentile(list, r -> r.hop1, 0.5), percentile(list, r -> r.hop1, 0.9), percentile(list, r -> r.hop1, 0.99),
                percentile(list, r -> r.hop1, 1), list.stream().filter(r -> r.hop1 > 200).count(), list.stream().filter(r -> r.hop1 > 2_000).count(),
                percentile(list, r -> r.hop2, 0.5), percentile(list, r -> r.hop2, 0.9), percentile(list, r -> r.hop2, 0.99),
                percentile(list, r -> r.hop2, 1), list.stream().filter(r -> r.hop2 > 200).count(), list.stream().filter(r -> r.hop2 > 2_000).count(),
                percentile(list, r -> r.owner1, 0.5), percentile(list, r -> r.owner1, 1), percentile(list, r -> r.owner2, 0.5),
                percentile(list, r -> r.owner2, 1)));
    }

    private void sample(String what, List<Reach> list) {
        out.add(("IMPACT_REACH %s: flagged p50 / p90 / max: 1 hop %,d / %,d / %,d; 2 hops %,d / %,d / %,d; unbounded %,d / %,d / %,d."
                + " One owner at most, p50 / max: 1 hop %,d / %,d; 2 hops %,d / %,d; unbounded %,d / %,d."
                + " Owners touched p50: %,d / %,d / %,d").formatted(what,
                percentile(list, r -> r.hop1, 0.5), percentile(list, r -> r.hop1, 0.9), percentile(list, r -> r.hop1, 1),
                percentile(list, r -> r.hop2, 0.5), percentile(list, r -> r.hop2, 0.9), percentile(list, r -> r.hop2, 1),
                percentile(list, r -> r.all, 0.5), percentile(list, r -> r.all, 0.9), percentile(list, r -> r.all, 1),
                percentile(list, r -> r.owner1, 0.5), percentile(list, r -> r.owner1, 1), percentile(list, r -> r.owner2, 0.5),
                percentile(list, r -> r.owner2, 1), percentile(list, r -> r.ownerAll, 0.5), percentile(list, r -> r.ownerAll, 1),
                percentile(list, r -> r.owners1, 0.5), percentile(list, r -> r.owners2, 0.5), percentile(list, r -> r.ownersAll, 0.5)));
        out.add("IMPACT_REACH %s sources: %s".formatted(what, Arrays.toString(list.stream().map(r -> r.code).toArray())));
    }
}
