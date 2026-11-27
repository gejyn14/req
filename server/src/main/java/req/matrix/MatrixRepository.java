package req.matrix;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import req.matrix.TraceMatrixView.NotApplicable;
import req.meta.ItemType;
import req.meta.LinkType;
import req.template.TemplateService.Required;
import tools.jackson.databind.json.JsonMapper;

/** The 추적표's reads: flat, live only, and in one snapshot, so a row never names an item the gap lists missed. */
@Repository
class MatrixRepository {

    private static final Logger log = LoggerFactory.getLogger(MatrixRepository.class);
    private static final String[] TRACED = {LinkType.GOAL_REQ.name(), LinkType.REFINES.name(), LinkType.REQ_ITEM.name(), LinkType.TESTS.name(),
            LinkType.DESCRIBES.name()};

    private final JdbcClient jdbc;
    private final JsonMapper json;

    MatrixRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    /**
     * Five statements in one read-only REPEATABLE READ transaction: the live items, the traced links of the project
     * (index-only through link_project; their ends are checked by the builder), the live items missing a key of
     * {@code required} for their type and 업무, the items with open 영향확인 flags, and the 해당 없음 of the project (the
     * builder keeps the live ones of both).
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    MatrixSource load(long projectId, List<Required> required) {
        long t0 = System.nanoTime();
        List<ItemFact> items = new ArrayList<>();
        jdbc.sql("select i.id, i.item_type, i.code, i.name, i.status, i.origin, i.biz_id, i.system_id, i.parent_id from " + LiveItems.FROM
                + " where " + LiveItems.WHERE).param(projectId).query(rs -> {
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
        jdbc.sql(LiveItems.undocumented("i.id")).param(LiveItems.requiredKeys(json, required)).param(projectId).query(rs -> {
            undocumented.add(rs.getLong(1));
        });
        long t3 = System.nanoTime();
        Set<Long> flagged = new HashSet<>(jdbc.sql("select distinct item_id from impact_flag where project_id = ?").param(projectId)
                .query(Long.class).list());
        long t4 = System.nanoTime();
        Map<Long, NotApplicable> notApplicable = new HashMap<>();
        jdbc.sql("select n.item_id, n.reason, u.display_name, n.set_at from not_applicable n join app_user u on u.id = n.set_by where n.project_id = ?")
                .param(projectId).query(rs -> {
                    long id = rs.getLong(1);
                    notApplicable.put(id, new NotApplicable(id, rs.getString(2), rs.getString(3), rs.getObject(4, OffsetDateTime.class).toInstant()));
                });
        long t5 = System.nanoTime();
        log.debug("trace-matrix {}: items {} ms ({} rows), links {} ms ({} rows), undocumented {} ms ({} rows), flagged {} ms ({} rows), "
                + "not applicable {} ms ({} rows)", projectId, ms(t0, t1), items.size(), ms(t1, t2), links.size(), ms(t2, t3), undocumented.size(),
                ms(t3, t4), flagged.size(), ms(t4, t5), notApplicable.size());
        return new MatrixSource(items, links, undocumented, flagged, notApplicable);
    }

    static String ms(long from, long to) {
        return String.format("%.1f", (to - from) / 1e6);
    }
}
