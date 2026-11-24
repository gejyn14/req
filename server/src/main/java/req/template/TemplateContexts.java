package req.template;

import java.util.List;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import req.meta.ItemType;

/** Builds the JDBC-backed lookups the coercer uses. */
@Component
public class TemplateContexts {

    private final JdbcClient jdbc;

    public TemplateContexts(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public CoreContext forProject(long projectId, List<String> statuses) {
        return new Jdbc(projectId, statuses);
    }

    private final class Jdbc implements CoreContext {
        private final long projectId;
        private final List<String> statuses;

        Jdbc(long projectId, List<String> statuses) {
            this.projectId = projectId;
            this.statuses = statuses;
        }

        /** An active user by login (case-insensitive) first, then by display name; a shared name is ambiguous. */
        @Override
        public Long userByLoginOrName(String text) {
            String t = text.trim();
            List<Long> byLogin = jdbc.sql("select id from app_user where active and lower(login) = lower(?)").param(t)
                    .query(Long.class).list();
            if (byLogin.size() == 1) return byLogin.get(0);
            List<Long> byName = jdbc.sql("select id from app_user where active and display_name = ?").param(t)
                    .query(Long.class).list();
            if (byName.size() > 1) {
                throw new FieldValueException("AMBIGUOUS_USER", "같은 이름의 사용자가 여럿입니다: " + t);
            }
            return byName.isEmpty() ? null : byName.get(0);
        }

        /** A live top-level item of the type in this project; child codes are only unique per parent, so never match. */
        @Override
        public Long itemByCode(ItemType type, String code) {
            return jdbc.sql("""
                    select id from item where project_id = ? and item_type = ? and code = ? and parent_id is null and deleted_at is null""")
                    .param(projectId).param(type.name()).param(code.trim()).query(Long.class).optional().orElse(null);
        }

        @Override
        public Long bizByCodeOrName(String text) {
            Long id = first("select id from biz where project_id = ? and code = ?", text, "select id from biz where project_id = ? and name = ?");
            if (id != null && !jdbc.sql("select active from biz where id = ?").param(id).query(Boolean.class).single()) {
                throw new FieldValueException("INVALID_BIZ", "사용하지 않는 업무입니다");
            }
            return id;
        }

        @Override
        public Long systemByName(String name) {
            return first("select id from current_system where project_id = ? and name = ?", name, null);
        }

        @Override
        public List<String> statuses() {
            return statuses;
        }

        private Long first(String sql, String text, String fallbackSql) {
            Long id = jdbc.sql(sql).param(projectId).param(text).query(Long.class).optional().orElse(null);
            if (id == null && fallbackSql != null) {
                id = jdbc.sql(fallbackSql).param(projectId).param(text).query(Long.class).list().stream().findFirst().orElse(null);
            }
            return id;
        }
    }
}
