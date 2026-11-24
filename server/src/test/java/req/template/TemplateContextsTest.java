package req.template;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.project.ProjectService;
import req.support.IntegrationTest;

class TemplateContextsTest extends IntegrationTest {

    @Autowired TemplateContexts contexts;
    @Autowired ProjectService projects;

    private long makeUser(String displayName, boolean active) {
        String login = uniqueLogin();
        createUser(login, Role.BA);
        jdbc.sql("update app_user set display_name = ?, active = ? where login = ?").param(displayName).param(active).param(login).update();
        return jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
    }

    private CoreContext ctx() {
        return contexts.forProject(jdbc.sql("select min(id) from project").query(Long.class).single(), List.of());
    }

    private static String code(Throwable t) {
        return ((FieldValueException) t).code();
    }

    @Test
    void loginWinsOverDisplayName() {
        long a = makeUser("이름A" + UUID.randomUUID(), true);
        String loginA = jdbc.sql("select login from app_user where id = ?").param(a).query(String.class).single();
        makeUser(loginA, true); // B's display name equals A's login
        assertThat(ctx().userByLoginOrName(loginA)).isEqualTo(a);
    }

    @Test
    void sharedDisplayNameIsAmbiguous() {
        String name = "동명" + UUID.randomUUID();
        makeUser(name, true);
        makeUser(name, true);
        assertThatThrownBy(() -> ctx().userByLoginOrName(name)).isInstanceOf(FieldValueException.class)
                .satisfies(e -> assertThat(code(e)).isEqualTo("AMBIGUOUS_USER"));
    }

    @Test
    void inactiveUsersDoNotResolve() {
        String name = "퇴사" + UUID.randomUUID();
        long id = makeUser(name, false);
        String login = jdbc.sql("select login from app_user where id = ?").param(id).query(String.class).single();
        assertThat(ctx().userByLoginOrName(name)).isNull();
        assertThat(ctx().userByLoginOrName(login)).isNull();
        var def = new FieldDef("k", "k", req.meta.FieldType.USER, java.util.Map.of(), false, null);
        assertThatThrownBy(() -> FieldCoercer.coerce(def, name, ctx())).satisfies(e -> assertThat(code(e)).isEqualTo("UNKNOWN_USER"));
    }

    @Test
    void uniqueDisplayNameIsTrimmed() {
        String name = "유일" + UUID.randomUUID();
        long id = makeUser(name, true);
        assertThat(ctx().userByLoginOrName("  " + name + " ")).isEqualTo(id);
    }

    @Test
    void inactiveBizIsRejected() {
        long p = projects.createProject("Q" + UUID.randomUUID().toString().substring(0, 8), "x", null);
        var b = projects.createBiz(p, "ZZ", "중지업무");
        CoreContext c = contexts.forProject(p, List.of());
        assertThat(c.bizByCodeOrName("ZZ")).isEqualTo(b.id());
        projects.updateBiz(p, b.id(), null, false);
        for (String text : List.of("ZZ", "중지업무")) {
            assertThatThrownBy(() -> FieldCoercer.coerceCore("biz", text, c)).isInstanceOf(FieldValueException.class)
                    .hasMessage("사용하지 않는 업무입니다").satisfies(e -> assertThat(code(e)).isEqualTo("INVALID_BIZ"));
        }
    }
}
