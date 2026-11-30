package req.auth;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import req.common.ApiException;

/**
 * 회원 가입: anyone may ask for an account from the login page, and nothing is an account until someone who may create
 * one of that role approves it ({@link UserService#requireOver}, as POST /api/admin/users). At most
 * {@code req.signup.max-pending} requests wait at once, so a sender cannot fill the table. A refusal says only that a
 * login is taken, never whether by an account or a request.
 */
@Service
public class SignupService {

    /** The roles a person may ask for: never a staff one. */
    static final Set<Role> REQUESTABLE = EnumSet.of(Role.BUSINESS, Role.BA, Role.DEV, Role.VIEWER);

    private final SignupRepository signups;
    private final UserRepository users;
    private final UserService userService;
    private final PasswordEncoder encoder;
    private final PasswordPolicy policy;
    private final AuditLog audit;
    private final Clock clock;
    private final BizAssigner biz;
    private final int maxPending;

    public SignupService(SignupRepository signups, UserRepository users, UserService userService, PasswordEncoder encoder,
            PasswordPolicy policy, AuditLog audit, Clock clock, BizAssigner biz,
            @Value("${req.signup.max-pending:100}") int maxPending) {
        this.signups = signups;
        this.users = users;
        this.userService = userService;
        this.encoder = encoder;
        this.policy = policy;
        this.audit = audit;
        this.clock = clock;
        this.biz = biz;
        this.maxPending = maxPending;
    }

    public void submit(String login, String displayName, String department, String password, String roleText, String ip) {
        String name = login == null ? "" : login.trim();
        UserService.checkLogin(name);
        String person = displayName == null ? "" : displayName.trim();
        if (person.isEmpty()) throw invalid("INVALID_NAME", "이름을 입력하세요.");
        if (person.length() > 50) throw invalid("INVALID_NAME", "이름은 50자 이하여야 합니다.");
        String dept = department == null ? "" : department.trim();
        if (dept.length() > 100) throw invalid("INVALID_DEPARTMENT", "부서는 100자 이하여야 합니다.");
        Role role = Role.parse(roleText);
        if (role == null || !REQUESTABLE.contains(role)) throw invalid("INVALID_ROLE", "희망 역할을 고르세요.");
        policy.check(password, name);
        // bcrypt reads 72 bytes: a longer password would end in a server error, not in a refusal
        if (password.getBytes(StandardCharsets.UTF_8).length > 72) {
            throw invalid("PASSWORD_POLICY", "비밀번호가 너무 깁니다. 영문 72자, 한글 24자 이하로 정하세요.");
        }
        // Refused cheaply before the slow hash, then again under the lock
        if (signups.count() >= maxPending) throw full();
        if (signups.taken(name)) throw taken();
        String hash = encoder.encode(password);
        switch (signups.insert(name, person, dept, hash, role, clock.instant(), maxPending)) {
            case FULL -> throw full();
            case TAKEN -> throw taken();
            case SENT -> audit.record(null, name, "SIGNUP_REQUEST", Map.of("role", role.name()), ip);
        }
    }

    public List<Map<String, Object>> list(UserPrincipal actor) {
        actor.require(Capability.REGISTER_TEAM);
        return signups.list().stream().map(SignupService::view).toList();
    }

    /**
     * Makes the account: active, with the password the person chose and no change asked, the role and 업무 given here.
     * The role is checked as POST /api/admin/users checks it.
     */
    @Transactional
    public Map<String, Object> approve(UserPrincipal actor, long id, String roleText, Set<Long> bizIds, String ip) {
        Role role = Role.parse(roleText);
        if (role == null) throw invalid("INVALID_ROLE", "알 수 없는 역할입니다.");
        UserService.requireOver(actor, role);
        SignupRepository.Row r = signups.delete(id).orElseThrow(SignupService::gone);
        long userId;
        try {
            userId = users.insert(r.login(), r.displayName(), r.department(), r.passwordHash(), role, false);
        } catch (DuplicateKeyException e) {
            throw new ApiException(HttpStatus.CONFLICT, "DUPLICATE_LOGIN", "이미 있는 아이디입니다. 이 신청은 거절하세요.");
        }
        if (!bizIds.isEmpty()) biz.assignBiz(userId, bizIds);
        audit.record(actor.id(), actor.login(), "USER_CREATE", Map.of("target", r.login(), "role", role.name(), "signup", true), ip);
        return userService.view(users.findById(userId).orElseThrow());
    }

    /** Deletes the request; its login is free again. Allowed to whoever may create an account of the role asked for. */
    @Transactional
    public void reject(UserPrincipal actor, long id, String ip) {
        SignupRepository.Row r = signups.find(id).orElseThrow(SignupService::gone);
        UserService.requireOver(actor, r.role());
        signups.delete(id).orElseThrow(SignupService::gone);
        audit.record(actor.id(), actor.login(), "SIGNUP_REJECT", Map.of("target", r.login(), "role", r.role().name()), ip);
    }

    private static Map<String, Object> view(SignupRepository.Row r) {
        var m = new LinkedHashMap<String, Object>();
        m.put("id", r.id());
        m.put("login", r.login());
        m.put("displayName", r.displayName());
        m.put("department", r.department());
        m.put("role", r.role().name());
        m.put("roleLabel", r.role().label());
        m.put("createdAt", r.createdAt().toString());
        return m;
    }

    private static ApiException invalid(String code, String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, code, message);
    }

    private static ApiException taken() {
        return new ApiException(HttpStatus.CONFLICT, "DUPLICATE_LOGIN", "이미 쓰고 있는 아이디입니다. 다른 아이디를 정하세요.");
    }

    private static ApiException full() {
        return new ApiException(HttpStatus.TOO_MANY_REQUESTS, "SIGNUP_FULL",
                "기다리는 가입 신청이 많아 지금은 받지 않습니다. 관리자에게 계정을 부탁하세요.");
    }

    private static ApiException gone() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "가입 신청을 찾을 수 없습니다. 다른 관리자가 이미 처리했을 수 있습니다.");
    }
}
