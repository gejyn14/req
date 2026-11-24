package req.project;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Set;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.meta.ItemType;

class PermissionsTest {

    private final Permissions permissions = new Permissions();
    private static final long ME = 7;
    private static final long BIZ = 100;

    private static UserPrincipal user(Role role, boolean assigned) {
        return new UserPrincipal(ME, "u", "U", role, assigned ? Set.of(BIZ) : Set.of(), false);
    }

    @ParameterizedTest(name = "{0} {1} assigned={2} mine={3} -> edit {4}")
    @CsvSource({
            "ADMIN,SCREEN,false,false,true",
            "ADMIN,GOAL,false,false,true",
            "VIEWER,SCREEN,true,true,false",
            "VIEWER,BIZ_REQ,true,true,false",
            "BUSINESS,BIZ_REQ,false,true,true",
            "BUSINESS,BIZ_REQ,true,false,false",
            "BUSINESS,SCREEN,true,true,false",
            "BA,GOAL,false,false,true",
            "BA,SCREEN,true,false,true",
            "BA,SCREEN,false,false,false",
            "BA,BA_REQ,true,false,true",
            "DEV,SCREEN,true,false,true",
            "DEV,SCREEN,false,false,false",
            "DEV,BA_REQ,true,false,false",
            "DEV,BIZ_REQ,true,false,false",
            "DEV,GOAL,true,false,false",
    })
    void canEdit(Role role, ItemType type, boolean assigned, boolean mine, boolean expected) {
        assertThat(permissions.canEdit(user(role, assigned), type, BIZ, mine ? ME : 999)).isEqualTo(expected);
    }

    @ParameterizedTest(name = "{0} {1} assigned={2} -> create {3}")
    @CsvSource({
            "ADMIN,SCREEN,false,true",
            "VIEWER,SCREEN,true,false",
            "BUSINESS,BIZ_REQ,false,true",
            "BUSINESS,BIZ_REQ,true,true",
            "BUSINESS,SCREEN,true,false",
            "BA,GOAL,false,true",
            "BA,SCREEN,false,false",
            "BA,SCREEN,true,true",
            "DEV,PROGRAM,true,true",
            "DEV,PROGRAM,false,false",
            "DEV,BA_REQ,true,false",
    })
    void canCreate(Role role, ItemType type, boolean assigned, boolean expected) {
        assertThat(permissions.canCreate(user(role, assigned), type, BIZ)).isEqualTo(expected);
    }

    @org.junit.jupiter.api.Test
    void nullBizNeverMatchesAssignment() {
        assertThat(permissions.canEdit(user(Role.BA, true), ItemType.SCREEN, null, 1)).isFalse();
    }

    @org.junit.jupiter.api.Test
    void everyoneCanComment() {
        for (Role r : Role.values()) assertThat(permissions.canComment(user(r, false))).isTrue();
    }

    @org.junit.jupiter.api.Test
    void requireAdminThrowsForeveryoneElse() {
        permissions.requireAdmin(user(Role.ADMIN, false));
        assertThatThrownBy(() -> permissions.requireAdmin(user(Role.BA, true)))
                .isInstanceOf(ApiException.class).hasMessageContaining("권한");
    }
}
