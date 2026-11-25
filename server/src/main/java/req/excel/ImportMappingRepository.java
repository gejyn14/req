package req.excel;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.meta.ItemType;

/** SQL of the import's saved mappings (import_mapping), and of the batches it wrote (import_batch). */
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

    /** Marks a batch as an import's, so the usage page tells its items from those written in req. */
    void recordBatch(UUID batchId, long projectId, long userId, Instant at) {
        jdbc.sql("insert into import_batch (batch_id, project_id, user_id, at) values (?, ?, ?, ?)")
                .param(batchId).param(projectId).param(userId).param(at.atOffset(ZoneOffset.UTC)).update();
    }
}
