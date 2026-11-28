package req.print;

import java.sql.Types;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Optional;
import org.springframework.jdbc.core.SqlParameterValue;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/** SQL for print_template, and the project's own pictures a logo may be. */
@Repository
class PrintTemplateRepository {

    private final JdbcClient jdbc;

    PrintTemplateRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    Optional<PrintTemplate> find(long projectId) {
        return jdbc.sql("""
                        select t.title_format, t.company, t.header, t.footer, t.logo_id, a.file_name, t.updated_at
                        from print_template t left join attachment a on a.id = t.logo_id where t.project_id = ?""")
                .param(projectId)
                .query((rs, n) -> {
                    Long logo = rs.getObject("logo_id", Long.class);
                    return new PrintTemplate(rs.getString("title_format"), rs.getString("company"), rs.getString("header"),
                            rs.getString("footer"), logo == null ? null : new PrintTemplate.Logo(logo, rs.getString("file_name")),
                            rs.getObject("updated_at", OffsetDateTime.class).toInstant());
                })
                .optional();
    }

    void save(long projectId, String titleFormat, String company, String header, String footer, Long logoId, long userId, Instant now) {
        jdbc.sql("""
                        insert into print_template (project_id, title_format, company, header, footer, logo_id, updated_by, updated_at)
                        values (?, ?, ?, ?, ?, ?, ?, ?)
                        on conflict (project_id) do update set title_format = excluded.title_format, company = excluded.company,
                          header = excluded.header, footer = excluded.footer, logo_id = excluded.logo_id,
                          updated_by = excluded.updated_by, updated_at = excluded.updated_at""")
                .param(projectId).param(titleFormat).param(company).param(header).param(footer)
                .param(new SqlParameterValue(Types.BIGINT, logoId)).param(userId).param(now.atOffset(ZoneOffset.UTC))
                .update();
    }

    /** A picture of the project itself (on no item or comment), not removed: what a logo may be. */
    boolean projectPicture(long projectId, long attachmentId) {
        return jdbc.sql("""
                        select count(*) from attachment where id = ? and project_id = ? and item_id is null and comment_id is null
                        and removed_at is null and content_type like 'image/%'""")
                .param(attachmentId).param(projectId).query(Long.class).single() > 0;
    }
}
