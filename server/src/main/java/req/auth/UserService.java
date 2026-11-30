package req.auth;

import java.time.Clock;
import java.time.Instant;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import req.common.ApiException;

/**
 * Operations on accounts, by {@link Capability#REGISTER_TEAM}; a staff account ({@link Role#staff()}), or a role change to or
 * from staff, needs {@link Capability#STAFF_ACCOUNTS} too.
 */
@Service
public class UserService {

    /** {@code uiVariant}: A or B, set by an admin alone (their own too); null leaves it. */
    public record Patch(String displayName, String department, String role, Boolean active, String uiVariant) {}

    private final UserRepository users;
    private final UserDirectory directory;
    private final PasswordEncoder encoder;
    private final AuditLog audit;
    private final Clock clock;
    private final ApplicationEventPublisher events;
    private final BizAssigner biz;

    public UserService(UserRepository users, UserDirectory directory, PasswordEncoder encoder, AuditLog audit,
            Clock clock, ApplicationEventPublisher events, BizAssigner biz) {
        this.biz = biz;
        this.clock = clock;
        this.events = events;
        this.users = users;
        this.directory = directory;
        this.encoder = encoder;
        this.audit = audit;
    }

    Map<String, Object> view(UserRepository.Row r) {
        var m = new LinkedHashMap<String, Object>();
        m.put("id", r.id());
        m.put("login", r.login());
        m.put("displayName", r.displayName());
        m.put("department", r.department());
        m.put("role", r.role().name());
        m.put("roleLabel", r.role().label());
        m.put("active", r.active());
        m.put("mustChangePassword", r.mustChangePassword());
        m.put("locked", r.lockedUntil() != null && r.lockedUntil().isAfter(clock.instant()));
        m.put("uiVariant", r.uiVariant());
        return m;
    }

    public List<Map<String, Object>> list(UserPrincipal actor) {
        actor.require(Capability.REGISTER_TEAM);
        return users.findAll().stream().map(this::view).toList();
    }

    public Map<String, Object> create(UserPrincipal actor, String login, String displayName, String department,
            Role role, String ip) {
        return create(actor, login, displayName, department, role, Set.of(), ip);
    }

    /** With its 업무 in the same transaction: an unknown 업무 leaves no account behind. */
    @Transactional
    public Map<String, Object> create(UserPrincipal actor, String login, String displayName, String department,
            Role role, Set<Long> bizIds, String ip) {
        requireOver(actor, role);
        String name = login.trim();
        checkLogin(name);
        String temp = TempPasswords.generate();
        long id;
        try {
            id = users.insert(name, displayName == null || displayName.isBlank() ? name : displayName.trim(),
                    department == null ? "" : department.trim(), encoder.encode(temp), role, true);
        } catch (DuplicateKeyException e) {
            throw new ApiException(HttpStatus.CONFLICT, "DUPLICATE_LOGIN", "이미 있는 아이디입니다.");
        }
        if (!bizIds.isEmpty()) biz.assignBiz(id, bizIds);
        audit.record(actor.id(), actor.login(), "USER_CREATE", Map.of("target", name, "role", role.name()), ip);
        var out = new LinkedHashMap<>(view(users.findById(id).orElseThrow()));
        out.put("tempPassword", temp);
        return out;
    }

    public Map<String, Object> update(UserPrincipal actor, long id, Patch patch, String ip) {
        UserRepository.Row u = find(id);
        if (patch.uiVariant() != null) {
            if (actor.role() != Role.ADMIN) throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "화면 A/B는 관리자만 바꿉니다.");
            if (!patch.uiVariant().equals("A") && !patch.uiVariant().equals("B")) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_VARIANT", "화면은 A나 B입니다.");
            }
            if (patch.displayName() == null && patch.department() == null && patch.role() == null && patch.active() == null) {
                return setVariant(actor, u, patch.uiVariant(), ip);
            }
        }
        Role role = u.role();
        if (patch.role() != null) {
            role = Role.parse(patch.role());
            if (role == null) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_ROLE", "알 수 없는 역할입니다.");
        }
        requireOver(actor, u.role(), role);
        boolean active = patch.active() == null ? u.active() : patch.active();
        if (actor.id() == id && (!active || role != u.role())) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_SELF_CHANGE", "자기 자신의 역할이나 사용 여부는 바꿀 수 없습니다. 다른 관리자에게 부탁하세요.");
        }
        String name = patch.displayName() == null || patch.displayName().isBlank() ? u.displayName() : patch.displayName().trim();
        String dept = patch.department() == null ? u.department() : patch.department().trim();
        users.updateProfile(id, name, dept, role, active);
        directory.invalidate(id);
        var detail = new LinkedHashMap<String, Object>();
        detail.put("target", u.login());
        if (role != u.role()) detail.put("role", role.name());
        if (active != u.active()) detail.put("active", active);
        if (!name.equals(u.displayName())) detail.put("displayName", name);
        if (!dept.equals(u.department())) detail.put("department", dept);
        audit.record(actor.id(), actor.login(), "USER_UPDATE", detail, ip);
        if (u.active() && u.role().writes() && !(active && role.writes())) events.publishEvent(new UserLeftRounds(actor.id(), id));
        if (patch.uiVariant() != null) return setVariant(actor, find(id), patch.uiVariant(), ip);
        return view(find(id));
    }

    /** An admin's alone, for any account, their own included. */
    private Map<String, Object> setVariant(UserPrincipal actor, UserRepository.Row u, String variant, String ip) {
        if (!variant.equals(u.uiVariant())) {
            users.setVariant(u.id(), variant);
            audit.record(actor.id(), actor.login(), "USER_UPDATE", Map.of("target", u.login(), "uiVariant", variant), ip);
        }
        return view(find(u.id()));
    }

    public String resetPassword(UserPrincipal actor, long id, String ip) {
        UserRepository.Row u = find(id);
        requireOver(actor, u.role());
        String temp = TempPasswords.generate();
        users.setPassword(id, encoder.encode(temp), true);
        directory.invalidate(id);
        audit.record(actor.id(), actor.login(), "PASSWORD_RESET", Map.of("target", u.login()), ip);
        return temp;
    }

    /** 업무 배정 of the account. */
    public void requireAssignable(UserPrincipal actor, long id) {
        requireOver(actor, find(id).role());
    }

    /** A login an account may have: no blanks, at most 50 characters. */
    static void checkLogin(String name) {
        if (name.isEmpty() || name.length() > 50 || name.chars().anyMatch(Character::isWhitespace)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_LOGIN", "아이디는 공백 없이 50자 이하여야 합니다.");
        }
    }

    /** May work on an account of these roles (before and after a change). */
    static void requireOver(UserPrincipal actor, Role... roles) {
        actor.require(Capability.REGISTER_TEAM);
        if (Arrays.stream(roles).anyMatch(Role::staff) && !actor.role().can(Capability.STAFF_ACCOUNTS)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "STAFF_ACCOUNT", "관리자와 PM 계정은 관리자만 다룹니다.");
        }
    }

    private UserRepository.Row find(long id) {
        return users.findById(id).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "사용자를 찾을 수 없습니다."));
    }
}
