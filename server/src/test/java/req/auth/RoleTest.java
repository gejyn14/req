package req.auth;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class RoleTest {

    @Test
    void readsTheLabelTheFormerDevLabelAndTheName() {
        assertThat(Role.DEV.label()).isEqualTo("개발자");
        assertThat(Role.parse("개발자")).isEqualTo(Role.DEV);
        assertThat(Role.parse(" 설계/개발 ")).as("a user sheet written before F49").isEqualTo(Role.DEV);
        assertThat(Role.parse("dev")).isEqualTo(Role.DEV);
        assertThat(Role.parse("설계")).isNull();
    }
}
