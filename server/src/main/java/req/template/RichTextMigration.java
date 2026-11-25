package req.template;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import tools.jackson.databind.json.JsonMapper;

/**
 * Requirement bodies become rich text (run by the Flyway migration in db.migration): the {@code content} field of
 * BIZ_REQ and BA_REQ goes from LONG_TEXT to RICH_TEXT, and each string it holds becomes {@code {doc, text}} through
 * {@link RichText#fromPlain}, as a paste of the same text would. The text is the string as it was, so search text,
 * item versions and history are left alone; history keeps the old strings, which every reader takes as text.
 * A string too large for a body stays a string (the editor shows it as paragraphs; the first save makes it a body or
 * says it is too long). A field an admin already gave another type is left alone, and a second run finds nothing to do.
 */
public final class RichTextMigration {

    private static final int BATCH = 500;

    private RichTextMigration() {}

    public static void run(Connection c) throws SQLException {
        List<long[]> templates = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement("""
                select f.id, t.id from template_field f join template t on t.id = f.template_id
                 where t.item_type in ('BIZ_REQ', 'BA_REQ') and f.key = 'content' and f.biz_id is null and f.field_type = 'LONG_TEXT'
                """); ResultSet rs = ps.executeQuery()) {
            while (rs.next()) templates.add(new long[] {rs.getLong(1), rs.getLong(2)});
        }
        try (PreparedStatement field = c.prepareStatement("update template_field set field_type = 'RICH_TEXT' where id = ?");
                PreparedStatement template = c.prepareStatement("update template set version = version + 1 where id = ?")) {
            for (long[] t : templates) {
                field.setLong(1, t[0]);
                field.addBatch();
                template.setLong(1, t[1]);
                template.addBatch();
            }
            field.executeBatch();
            template.executeBatch();
        }
        for (long[] t : templates) bodies(c, t[1]);
    }

    private static void bodies(Connection c, long templateId) throws SQLException {
        try (PreparedStatement read = c.prepareStatement("""
                select i.id, i.fields->>'content' from item i join template t on t.project_id = i.project_id and t.item_type = i.item_type
                 where t.id = ? and jsonb_typeof(i.fields->'content') = 'string'
                """);
                PreparedStatement write = c.prepareStatement("update item set fields = jsonb_set(fields, '{content}', ?::jsonb) where id = ?")) {
            read.setLong(1, templateId);
            read.setFetchSize(BATCH);
            int pending = 0;
            try (ResultSet rs = read.executeQuery()) {
                while (rs.next()) {
                    String body;
                    try {
                        body = JsonMapper.shared().writeValueAsString(RichText.fromPlain(rs.getString(2)));
                    } catch (FieldValueException tooLarge) {
                        continue;
                    }
                    write.setString(1, body);
                    write.setLong(2, rs.getLong(1));
                    write.addBatch();
                    if (++pending == BATCH) {
                        write.executeBatch();
                        pending = 0;
                    }
                }
            }
            if (pending > 0) write.executeBatch();
        }
    }
}
