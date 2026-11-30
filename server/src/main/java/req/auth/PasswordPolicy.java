package req.auth;

import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import req.common.ApiException;

/** Minimum length, at most 72 bytes (all bcrypt reads), letters and digits both, and not equal to the login. */
@Component
public class PasswordPolicy {

    private final int minLength;

    public PasswordPolicy(@Value("${req.security.password.min-length:10}") int minLength) {
        this.minLength = minLength;
    }

    public void check(String password, String login) {
        if (password == null || password.length() < minLength) {
            throw fail("비밀번호는 " + minLength + "자 이상이어야 합니다.");
        }
        if (password.getBytes(StandardCharsets.UTF_8).length > 72) {
            throw fail("비밀번호가 너무 깁니다. 영문 72자, 한글 24자 이하로 정하세요.");
        }
        boolean letter = password.chars().anyMatch(Character::isLetter);
        boolean digit = password.chars().anyMatch(Character::isDigit);
        if (!letter || !digit) throw fail("비밀번호에는 문자와 숫자가 모두 들어가야 합니다.");
        if (login != null && password.equalsIgnoreCase(login)) throw fail("비밀번호는 아이디와 같을 수 없습니다.");
    }

    private static ApiException fail(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "PASSWORD_POLICY", message);
    }
}
