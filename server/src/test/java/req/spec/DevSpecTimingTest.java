package req.spec;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.DoubleSupplier;
import java.util.zip.GZIPInputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.baseline.BaselineService;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * 개발 명세 on the 50,050-item seed of docs/perf/phase2.md: the widest BA 요구사항, a 테이블 given 300 컬럼, and the hub
 * 테이블 with the most 사용처. Prints SPEC_TIMING lines: the GET with gzip, cold (the first) and warm (the next 20), and
 * the service alone (the reads and their assembly, without JSON or HTTP), warm. Writes each answer to
 * build/spec-50k-*.json for the browser timing in perf.spec.ts. Minutes long: only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class DevSpecTimingTest extends IntegrationTest {

    private static final int RUNS = 21;
    private static final int COLUMNS = 300;

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired DevSpecService specs;
    @Autowired BaselineService baselines;

    private final List<String> out = new ArrayList<>();

    @Test
    void specsOfA50kProject() throws Exception {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("DS" + UUID.randomUUID().toString().substring(0, 6), "명세 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        try {
            seed.seed();
            long widestBa = jdbc.sql("""
                    select i.id from item i join link l on l.from_id = i.id or l.to_id = i.id
                    where i.project_id = ? and i.item_type = 'BA_REQ' group by i.id order by count(*) desc, i.id limit 1""")
                    .param(p).query(Long.class).single();
            long hub = jdbc.sql("""
                    select l.to_id from link l join item i on i.id = l.to_id
                    where l.project_id = ? and l.link_type = 'USES' and i.item_type = 'TABLE' group by l.to_id order by count(*) desc, l.to_id limit 1""")
                    .param(p).query(Long.class).single();
            long wide = jdbc.sql("""
                    select i.id from item i join link l on l.to_id = i.id and l.link_type = 'REQ_ITEM'
                    where i.project_id = ? and i.item_type = 'TABLE' and i.id <> ? group by i.id order by count(*) desc, i.id limit 1""")
                    .param(p).param(hub).query(Long.class).single();
            jdbc.sql("""
                    insert into item (project_id, item_type, code, name, biz_id, origin, parent_id, sort_key, fields, created_by, updated_by)
                    select t.project_id, 'TABLE_COLUMN', 'COL_' || lpad(g::text, 3, '0'), '컬럼 ' || g, t.biz_id, 'CURRENT', t.id, 'z' || lpad(g::text, 6, '0'),
                      jsonb_build_object('data_type', 'VARCHAR2(' || (g % 40 + 1) || ')', 'length', (g % 40 + 1)::text, 'nullable', g % 3 = 0,
                        'description', '업무상 의미를 적은 설명 ' || g),
                      ?, ?
                    from item t cross join generate_series(1, ?) g where t.id = ?""")
                    .param(admin.id()).param(admin.id()).param(COLUMNS - columns(wide)).param(wide).update();
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();
            out.add("SPEC_TIMING seed: %,d items, %,d links".formatted(count("item", p), count("link", p)));

            TestSession s = admin();
            time(s, "ba", widestBa, null);
            time(s, "table300", wide, null);
            time(s, "hub", hub, null);

            // Against a 설계 확정 기준선 of every 업무, after 30 of the 300 컬럼 and the hub changed and 5 컬럼 went (F1).
            long stage = baselines.stages(p).stream().filter(st -> st.name().equals("설계 확정")).findFirst().orElseThrow().id();
            long t0 = System.nanoTime();
            var b = baselines.create(admin, p, "명세 시간", stage, null);
            out.add("SPEC_TIMING 기준선 of every 업무: %.0f ms, %,d items, %,d links".formatted((System.nanoTime() - t0) / 1e6, b.itemCount(), b.linkCount()));
            jdbc.sql("""
                    update item set fields = fields || jsonb_build_object('data_type', 'NUMBER(9)'), version = version + 1
                    where id in (select id from item where parent_id = ? and deleted_at is null order by sort_key limit 30)""").param(wide).update();
            jdbc.sql("""
                    update item set deleted_at = now()
                    where id in (select id from item where parent_id = ? and deleted_at is null order by sort_key desc limit 5)""").param(wide).update();
            jdbc.sql("update item set name = name || ' 변경', version = version + 1 where id = ?").param(hub).update();
            time(s, "table300 vs 기준선", wide, b.id());
            time(s, "hub vs 기준선", hub, b.id());
            String used = "/api/projects/" + p + "/baselines/used-changes";
            List<Double> warm = new ArrayList<>();
            for (int run = 0; run < RUNS; run++) {
                long u0 = System.nanoTime();
                TestResponse r = s.get(used, Map.of("Accept-Encoding", "gzip"));
                double ms = (System.nanoTime() - u0) / 1e6;
                assertThat(r.status()).isEqualTo(200);
                if (run == 0) {
                    byte[] json = "gzip".equals(r.header("Content-Encoding")) ? gunzip(r.body()) : r.body();
                    out.add("SPEC_TIMING used-changes: %,d 프로그램 counted, JSON %,d bytes; cold GET %.1f ms".formatted(
                            jsonMapper.readTree(json).path("counts").size(), json.length, ms));
                } else warm.add(ms);
            }
            out.add("SPEC_TIMING used-changes warm GET (%d runs) %s".formatted(warm.size(), stats(warm)));
        } finally {
            out.forEach(System.out::println);
            seed.delete();
        }
    }

    private int columns(long table) {
        return jdbc.sql("select count(*) from item where parent_id = ? and deleted_at is null").param(table).query(Integer.class).single();
    }

    private long count(String table, long p) {
        return jdbc.sql("select count(*) from " + table + " where project_id = ?").param(p).query(Long.class).single();
    }

    private void time(TestSession s, String name, long id, Long baseline) throws Exception {
        String path = "/api/items/" + id + "/spec" + (baseline == null ? "" : "?baseline=" + baseline);
        List<Double> warm = new ArrayList<>();
        for (int run = 0; run < RUNS; run++) {
            long t0 = System.nanoTime();
            TestResponse r = s.get(path, Map.of("Accept-Encoding", "gzip"));
            double ms = (System.nanoTime() - t0) / 1e6;
            assertThat(r.status()).isEqualTo(200);
            if (run > 0) {
                warm.add(ms);
                continue;
            }
            byte[] json = "gzip".equals(r.header("Content-Encoding")) ? gunzip(r.body()) : r.body();
            if (baseline == null) Files.write(Path.of("build", "spec-50k-" + name + ".json"), json);
            JsonNode v = jsonMapper.readTree(json);
            StringBuilder sections = new StringBuilder();
            int items = 0, children = v.path("root").path("children").size();
            for (JsonNode sec : v.path("sections")) {
                sections.append(' ').append(sec.path("part").asString()).append(' ').append(sec.path("type").asString()).append(' ')
                        .append(sec.path("items").size()).append(',');
                items += sec.path("items").size();
                for (JsonNode it : sec.path("items")) children += it.path("children").size();
            }
            out.add("SPEC_TIMING %s %s (#%d): %,d linked items, %,d children;%s JSON %,d bytes, %,d sent (%s)".formatted(name,
                    v.path("root").path("item").path("code").asString(), id, items, children, sections, json.length, r.body().length,
                    r.header("Content-Encoding").isEmpty() ? "identity" : r.header("Content-Encoding")));
            out.add("SPEC_TIMING %s cold GET %.1f ms".formatted(name, ms));
        }
        out.add("SPEC_TIMING %s warm GET (%d runs) %s".formatted(name, warm.size(), stats(warm)));
        List<Double> service = new ArrayList<>();
        DoubleSupplier once = () -> {
            long t0 = System.nanoTime();
            specs.spec(id, baseline);
            return (System.nanoTime() - t0) / 1e6;
        };
        for (int run = 0; run < RUNS - 1; run++) service.add(once.getAsDouble());
        out.add("SPEC_TIMING %s warm service only (%d runs) %s".formatted(name, service.size(), stats(service)));
    }

    private static String stats(List<Double> ms) {
        double[] a = ms.stream().mapToDouble(Double::doubleValue).sorted().toArray();
        return "p50 %.1f / p95 %.1f / max %.1f ms".formatted(a[a.length / 2], a[(int) Math.ceil(0.95 * a.length) - 1], a[a.length - 1]);
    }

    private static byte[] gunzip(byte[] body) throws Exception {
        try (var in = new GZIPInputStream(new ByteArrayInputStream(body))) {
            return in.readAllBytes();
        }
    }
}
