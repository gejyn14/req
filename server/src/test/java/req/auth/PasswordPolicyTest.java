package req.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.http.HttpStatus;
import req.common.ApiException;

class PasswordPolicyTest {

    private final PasswordPolicy policy = new PasswordPolicy(10);

    @ParameterizedTest
    @CsvSource({"abc12345,PASSWORD_POLICY", "abcdefghij,PASSWORD_POLICY", "1234567890,PASSWORD_POLICY",
        "kim0000001,ok", "비밀번호12345가,ok"})
    void policy(String pw, String expected) {
        if (expected.equals("ok")) {
            policy.check(pw, "someone");
            return;
        }
        assertThatThrownBy(() -> policy.check(pw, "someone")).isInstanceOfSatisfying(ApiException.class, e -> {
            assertThat(e.code()).isEqualTo(expected);
            assertThat(e.status()).isEqualTo(HttpStatus.BAD_REQUEST);
        });
    }

    @org.junit.jupiter.api.Test
    void passwordsPastBcryptsSeventyTwoBytesAreRefusedNotHashed() {
        policy.check("a1" + "x".repeat(70), "someone");
        assertThatThrownBy(() -> policy.check("a1" + "x".repeat(71), "someone"))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("PASSWORD_POLICY"));
        assertThatThrownBy(() -> policy.check("가1" + "나".repeat(24), "someone"))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("PASSWORD_POLICY"));
    }

    @org.junit.jupiter.api.Test
    void passwordEqualToLoginIsRejected() {
        assertThatThrownBy(() -> policy.check("kim0000001", "kim0000001"))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("PASSWORD_POLICY"));
        assertThatThrownBy(() -> policy.check("KIM0000001", "kim0000001"))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("PASSWORD_POLICY"));
    }

    @org.junit.jupiter.api.Test
    void generatedTempPasswordsSatisfyThePolicy() {
        for (int i = 0; i < 200; i++) {
            String pw = TempPasswords.generate();
            assertThat(pw).hasSize(12).matches("[A-HJ-NP-Za-km-z2-9]{12}").matches(".*[A-Za-z].*").matches(".*[0-9].*");
            policy.check(pw, "someone");
        }
    }
}
