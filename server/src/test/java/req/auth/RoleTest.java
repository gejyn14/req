package req.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Arrays;
import org.junit.jupiter.api.Test;

class RoleTest {

    @Test
    void onlyTheAdminAndThePmAreStaff_aBaMaking업무IsNot() {
        assertThat(Arrays.stream(Role.values()).filter(Role::staff)).containsExactly(Role.ADMIN, Role.PM);
        assertThat(Role.BA.capabilities()).containsExactly(Capability.ADD_BIZ);
        assertThat(Role.BA.staff()).as("a BA's account stays one a PM manages").isFalse();
        assertThat(Arrays.stream(Role.values()).filter(r -> r.can(Capability.ADD_BIZ))).containsExactly(Role.ADMIN, Role.PM, Role.BA);
    }

    @Test
    void readsTheLabelTheFormerDevLabelAndTheName() {
        assertThat(Role.DEV.label()).isEqualTo("개발자");
        assertThat(Role.parse("개발자")).isEqualTo(Role.DEV);
        assertThat(Role.parse(" 설계/개발 ")).as("a user sheet written before F49").isEqualTo(Role.DEV);
        assertThat(Role.parse("dev")).isEqualTo(Role.DEV);
        assertThat(Role.parse("설계")).isNull();
    }
}
