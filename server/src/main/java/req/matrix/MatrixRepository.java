package req.matrix;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import req.meta.ItemType;
import req.meta.LinkType;
import req.template.TemplateService.Required;
import tools.jackson.databind.json.JsonMapper;

/** The 추적표's reads: flat, live only, and in one snapshot, so a row never names an item the gap lists missed. */
@Repository
class MatrixRepository {

    private static final Logger log = LoggerFactory.getLogger(MatrixRepository.class);
    private static final String[] TRACED = {LinkType.GOAL_REQ.name(), LinkType.REFINES.name(), LinkType.REQ_ITEM.name(), LinkType.TESTS.name()};
    private static final String LIVE = "i.project_id = ? and i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)";

    private final JdbcClient jdbc;
    private final JsonMapper json;

    MatrixRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    /**
     * Three statements in one read-only REPEATABLE READ transaction: the live items, the traced links of the project
     * (index-only through link_project; their ends are checked by the builder), and the live items missing a key of
     * {@code required} for their type and 업무. Flags come with 영향확인 (U4); until then none.
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    MatrixSource load(long projectId, List<Required> required) {
        long t0 = System.nanoTime();
        List<ItemFact> items = new ArrayList<>();
        jdbc.sql("select i.id, i.item_type, i.code, i.name, i.status, i.origin, i.biz_id, i.system_id, i.parent_id "
                + "from item i left join item p on p.id = i.parent_id where " + LIVE).param(projectId).query(rs -> {
                    items.add(new ItemFact(rs.getLong(1), ItemType.valueOf(rs.getString(2)), rs.getString(3), rs.getString(4), rs.getString(5),
                            rs.getString(6), rs.getObject(7, Long.class), rs.getObject(8, Long.class), rs.getObject(9, Long.class)));
                });
        long t1 = System.nanoTime();
        List<LinkFact> links = new ArrayList<>();
        jdbc.sql("select link_type, from_id, to_id from link where project_id = ? and link_type = any(?)").param(projectId).param(TRACED)
                .query(rs -> {
                    links.add(new LinkFact(LinkType.valueOf(rs.getString(1)), rs.getLong(2), rs.getLong(3)));
                });
        long t2 = System.nanoTime();
        Set<Long> undocumented = new HashSet<>();
        Map<String, List<String>> keys = new LinkedHashMap<>();
        for (Required r : required) keys.put(r.type().name() + ":" + (r.bizId() == null ? "" : r.bizId()), r.keys());
        // jsonb_exists_all is the ?& operator, whose ? JDBC would take for a parameter.
        jdbc.sql("select i.id from item i join (select r.key as k, array(select jsonb_array_elements_text(r.value)) as keys "
                + "from jsonb_each(?::jsonb) r) req on req.k = i.item_type || ':' || coalesce(i.biz_id::text, '') "
                + "left join item p on p.id = i.parent_id where " + LIVE + " and not jsonb_exists_all(i.fields, req.keys)")
                .param(json.writeValueAsString(keys)).param(projectId).query(rs -> {
                    undocumented.add(rs.getLong(1));
                });
        long t3 = System.nanoTime();
        log.debug("trace-matrix {}: items {} ms ({} rows), links {} ms ({} rows), undocumented {} ms ({} rows)", projectId, ms(t0, t1),
                items.size(), ms(t1, t2), links.size(), ms(t2, t3), undocumented.size());
        return new MatrixSource(items, links, undocumented, Set.of());
    }

    static String ms(long from, long to) {
        return String.format("%.1f", (to - from) / 1e6);
    }
}
