package req.mention;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import req.link.ItemRef;
import req.meta.ItemType;

/**
 * The #item chips of rich text bodies (§6.8) as rows of {@code item_mention}: (source item, field, target item). The
 * bodies are the truth and these rows are derived from them, so a field's rows are only ever replaced whole. A mention
 * is not a typed link: no 영향확인, and the 추적표 and 누락 점검 never read it.
 */
@Service
public class MentionIndex {

    /** The field key of an item's co-edited document (req.doc): its readable copy's chips, labelled 문서. */
    public static final String DOCUMENT = "document";

    /** The most rows each direction of {@link #of} gives. */
    static final int LIMIT = 200;

    /** What one field's value names now. */
    public record Field(long sourceId, String key, Collection<Long> itemIds) {}

    /** One end of a mention as 연결 shows it: the other item, and the field whose text holds the chip. */
    public record Ref(ItemRef item, String field, String fieldLabel) {}

    /** 본문에서 언급 (what the item's text mentions) and 언급된 곳 (the texts that mention it), live items only. */
    public record View(List<Ref> mentions, List<Ref> mentionedBy) {}

    private final JdbcClient jdbc;

    MentionIndex(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** {@link #replace(List)} for one field. */
    public void replace(long sourceItemId, String fieldKey, Collection<Long> itemIds) {
        replace(List.of(new Field(sourceItemId, fieldKey, itemIds)));
    }

    /**
     * In the caller's transaction (IllegalStateException without one), which must hold the source items' row locks: each
     * field's rows become the items it names that are in the source's project, the source itself left out. Two
     * statements however many fields. Running it again with the same fields changes nothing.
     */
    public void replace(List<Field> fields) {
        if (fields.isEmpty()) return;
        if (!TransactionSynchronizationManager.isActualTransactionActive()) throw new IllegalStateException("replace needs the write's transaction");
        Long[] sources = new Long[fields.size()];
        String[] keys = new String[fields.size()];
        List<Long> rowSources = new ArrayList<>();
        List<String> rowKeys = new ArrayList<>();
        List<Long> rowTargets = new ArrayList<>();
        for (int i = 0; i < fields.size(); i++) {
            Field f = fields.get(i);
            sources[i] = f.sourceId();
            keys[i] = f.key();
            for (long target : f.itemIds()) {
                rowSources.add(f.sourceId());
                rowKeys.add(f.key());
                rowTargets.add(target);
            }
        }
        jdbc.sql("""
                delete from item_mention m using unnest(?::bigint[], ?::text[]) f(source_id, field_key)
                where m.source_id = f.source_id and m.field_key = f.field_key""")
                .param(sources).param(keys).update();
        if (rowTargets.isEmpty()) return;
        jdbc.sql("""
                insert into item_mention (source_id, field_key, target_id)
                select f.source_id, f.field_key, t.id from unnest(?::bigint[], ?::text[], ?::bigint[]) f(source_id, field_key, target_id)
                join item s on s.id = f.source_id join item t on t.id = f.target_id and t.project_id = s.project_id and t.id <> s.id
                on conflict do nothing""")
                .param(rowSources.toArray(Long[]::new)).param(rowKeys.toArray(String[]::new)).param(rowTargets.toArray(Long[]::new)).update();
    }

    /** Both directions for the item, each at most {@value #LIMIT} rows in code order; a trashed item at the other end is left out. */
    public View of(long itemId) {
        return new View(refs("m.target_id", "m.source_id", itemId), refs("m.source_id", "m.target_id", itemId));
    }

    /** {@code shown}: the column of the item listed; {@code given}: the column that is {@code itemId}. The field is the source's. */
    private List<Ref> refs(String shown, String given, long itemId) {
        return jdbc.sql("""
                select m.field_key, coalesce(tf.label, case when m.field_key = '%4$s' then '문서' end, m.field_key) as field_label, i.id, i.item_type, i.code, i.name, i.origin, i.status,
                  coalesce(i.biz_id, p.biz_id) as biz_id
                from item_mention m join item i on i.id = %1$s left join item p on p.id = i.parent_id
                join item s on s.id = m.source_id
                left join template t on t.project_id = s.project_id and t.item_type = s.item_type
                left join template_field tf on tf.template_id = t.id and tf.key = m.field_key
                where %2$s = ? and i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)
                order by i.code, i.id, m.field_key limit %3$d""".formatted(shown, given, LIMIT, DOCUMENT))
                .param(itemId)
                .query((rs, n) -> new Ref(ref(rs), rs.getString("field_key"), rs.getString("field_label")))
                .list();
    }

    private static ItemRef ref(ResultSet rs) throws SQLException {
        return new ItemRef(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"),
                rs.getString("origin"), rs.getString("status"), rs.getObject("biz_id", Long.class));
    }
}
