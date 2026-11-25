package db.migration;

import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;
import req.template.RichTextMigration;

/** Requirement bodies become rich text ({@link RichTextMigration}); its version is this class name and nowhere else. */
public class V16__RichText extends BaseJavaMigration {

    @Override
    public void migrate(Context context) throws Exception {
        RichTextMigration.run(context.getConnection());
    }
}
