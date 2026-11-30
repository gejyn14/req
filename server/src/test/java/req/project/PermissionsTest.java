package req.project;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Set;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import req.auth.Capability;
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
            // a PM reads items like 조회, even in a 업무 assigned to them (F46)
            "PM,SCREEN,true,true,false",
            "PM,BIZ_REQ,true,true,false",
            "PM,GOAL,true,true,false",
            "BUSINESS,BIZ_REQ,false,true,true",
            "BUSINESS,BIZ_REQ,true,false,false",
            "BUSINESS,SCREEN,true,true,false",
            "BA,GOAL,false,false,true",
            "BA,SCREEN,true,false,true",
            "BA,SCREEN,false,false,false",
            "BA,BA_REQ,true,false,true",
            // the item as a whole (links, comment resolve, its triage cells): a BA works on any 현업 요구사항 of the 업무
            "BA,BIZ_REQ,true,false,true",
            "BA,BIZ_REQ,false,false,false",
            "DEV,SCREEN,true,false,true",
            "DEV,SCREEN,false,false,false",
            "DEV,BA_REQ,true,false,false",
            "DEV,BIZ_REQ,true,false,false",
            "DEV,GOAL,true,false,false",
    })
    void canEdit(Role role, ItemType type, boolean assigned, boolean mine, boolean expected) {
        assertThat(permissions.canEdit(user(role, assigned), type, BIZ, mine ? ME : 999)).isEqualTo(expected);
    }

    @ParameterizedTest(name = "{0} {1} mine={2} {3} -> edit {4}")
    @CsvSource({
            // a 현업 요구사항 someone else wrote: a BA triages it and keeps what it says (spec §6.3)
            "BA,BIZ_REQ,false,biz,true",
            "BA,BIZ_REQ,false,system,true",
            "BA,BIZ_REQ,false,status,true",
            "BA,BIZ_REQ,false,owner,true",
            "BA,BIZ_REQ,false,name,false",
            "BA,BIZ_REQ,false,code,false",
            "BA,BIZ_REQ,false,origin,false",
            "BA,BIZ_REQ,false,fields.content,false",
            // one the BA wrote, and every other type: the item's rule
            "BA,BIZ_REQ,true,name,true",
            "BA,BIZ_REQ,true,fields.content,true",
            "BA,BA_REQ,false,name,true",
            "BA,SCREEN,false,fields.menu_path,true",
            "ADMIN,BIZ_REQ,false,name,true",
            "BUSINESS,BIZ_REQ,true,name,true",
            "BUSINESS,BIZ_REQ,false,status,false",
            "DEV,BIZ_REQ,false,status,false",
            "VIEWER,BIZ_REQ,true,status,false",
    })
    void canEditCell(Role role, ItemType type, boolean mine, String field, boolean expected) {
        assertThat(permissions.canEditCell(user(role, true), type, BIZ, mine ? ME : 999, field)).isEqualTo(expected);
    }

    @ParameterizedTest(name = "{0} {1} assigned={2} owner={3} -> clear 영향확인 {4}")
    @CsvSource({
            "ADMIN,PROGRAM,false,false,true",
            "DEV,PROGRAM,true,false,true",
            "DEV,PROGRAM,false,false,false",
            "DEV,PROGRAM,false,true,true",
            // the owner clears the flags of what they own, whatever their role
            "VIEWER,PROGRAM,true,true,true",
            "VIEWER,PROGRAM,true,false,false",
            "BUSINESS,BA_REQ,true,false,false",
            "BUSINESS,BA_REQ,true,true,true",
            "BA,BIZ_REQ,true,false,true",
    })
    void canClearImpact(Role role, ItemType type, boolean assigned, boolean owner, boolean expected) {
        Long ownerId = owner ? ME : 999L;
        assertThat(permissions.canClearImpact(user(role, assigned), type, BIZ, 999, ownerId)).isEqualTo(expected);
        if (!owner) assertThat(permissions.canClearImpact(user(role, assigned), type, BIZ, 999, null)).isEqualTo(expected);
    }

    @ParameterizedTest(name = "{0} {1} mine={2} -> delete, attach {3}")
    @CsvSource({
            "BA,BIZ_REQ,false,false",
            "BA,BIZ_REQ,true,true",
            "BA,BA_REQ,false,true",
            "BA,SCREEN,false,true",
            "ADMIN,BIZ_REQ,false,true",
            "BUSINESS,BIZ_REQ,true,true",
            "BUSINESS,BIZ_REQ,false,false",
            "DEV,SCREEN,false,true",
            "VIEWER,SCREEN,true,false",
    })
    void canRewrite(Role role, ItemType type, boolean mine, boolean expected) {
        assertThat(permissions.canRewrite(user(role, true), type, BIZ, mine ? ME : 999)).isEqualTo(expected);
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

    @ParameterizedTest(name = "{0} assigned={1} biz={2} -> 해당 없음 {3}")
    @CsvSource({
            "ADMIN,false,true,true",
            "ADMIN,false,false,true",
            "BA,true,true,true",
            "BA,false,true,false",
            "BA,true,false,false",
            "DEV,true,true,false",
            "BUSINESS,true,true,false",
            "VIEWER,true,true,false"})
    void canSetAside(Role role, boolean assigned, boolean hasBiz, boolean expected) {
        assertThat(permissions.canSetAside(user(role, assigned), hasBiz ? BIZ : null)).isEqualTo(expected);
    }

    @org.junit.jupiter.api.Test
    void nullBizNeverMatchesAssignment() {
        assertThat(permissions.canEdit(user(Role.BA, true), ItemType.SCREEN, null, 1)).isFalse();
    }

    @org.junit.jupiter.api.Test
    void everyoneCanComment() {
        for (Role r : Role.values()) assertThat(permissions.canComment(user(r, false))).isTrue();
    }

    @ParameterizedTest(name = "{0} {1} -> {2}")
    @CsvSource({
            "ADMIN,PROJECT_SETTINGS,true",
            "ADMIN,STAFF_ACCOUNTS,true",
            "PM,TAKE_BASELINE,true",
            "PM,REGISTER_TEAM,true",
            "PM,USAGE,true",
            "PM,DELETE_BASELINE,false",
            "PM,STAFF_ACCOUNTS,false",
            "PM,PROJECT_SETTINGS,false",
            "PM,FEEDBACK,false",
            "BA,REGISTER_TEAM,false",
            "BA,ADD_BIZ,true",
            "PM,ADD_BIZ,true",
            "DEV,ADD_BIZ,false",
            "BUSINESS,ADD_BIZ,false",
            "VIEWER,ADD_BIZ,false",
            "VIEWER,USAGE,false",
    })
    void requireRefusesAPowerTheRoleLacks(Role role, Capability c, boolean holds) {
        UserPrincipal u = user(role, true);
        if (holds) u.require(c);
        else assertThatThrownBy(() -> u.require(c)).isInstanceOf(ApiException.class).hasMessageContaining("권한");
    }
}
