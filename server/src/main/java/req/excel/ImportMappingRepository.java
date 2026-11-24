package req.excel;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.meta.ItemType;

/** SQL of the import: saved mappings (import_mapping), and the one item read the batch engine does not offer. */
@Repository
class ImportMappingRepository {

    /** A saved mapping; {@code config} is the request as JSON. */
    record Row(String name, String headerSignature, String config, Instant updatedAt) {}

    private final JdbcClient jdbc;

    ImportMappingRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** Inserts, or replaces the signature and config of the mapping with that name (its creator stays). */
    void upsert(long projectId, ItemType type, String name, String signature, String config, long userId, Instant now) {
        jdbc.sql("""
                insert into import_mapping (project_id, item_type, name, header_signature, config, created_by, updated_at)
                values (?, ?, ?, ?, ?::jsonb, ?, ?)
                on conflict (project_id, item_type, name)
                do update set header_signature = excluded.header_signature, config = excluded.config, updated_at = excluded.updated_at""")
                .param(projectId).param(type.name()).param(name).param(signature).param(config).param(userId)
                .param(now.atOffset(ZoneOffset.UTC)).update();
    }

    /** The type's mappings, the last saved first. */
    List<Row> list(long projectId, ItemType type) {
        return jdbc.sql("select name, header_signature, config::text as config, updated_at from import_mapping "
                + "where project_id = ? and item_type = ? order by updated_at desc, id desc")
                .param(projectId).param(type.name())
                .query((rs, n) -> new Row(rs.getString("name"), rs.getString("header_signature"), rs.getString("config"),
                        rs.getObject("updated_at", OffsetDateTime.class).toInstant()))
                .list();
    }

    /** Who created each live item of the type: the edit right of BUSINESS depends on it. */
    Map<Long, Long> creators(long projectId, ItemType type) {
        Map<Long, Long> out = new HashMap<>();
        jdbc.sql("select id, created_by from item where project_id = ? and item_type = ? and deleted_at is null")
                .param(projectId).param(type.name()).query(rs -> {
                    out.put(rs.getLong(1), rs.getLong(2));
                });
        return out;
    }
}
