package req.auth;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/** SQL for app_user. */
@Repository
public class UserRepository {

    public record Row(long id, String login, String displayName, String department, String passwordHash, Role role,
            boolean active, boolean mustChangePassword, int failedLogins, Instant lockedUntil, Instant createdAt, String uiVariant) {}

    private static final String COLUMNS = "id, login, display_name, department, password_hash, role, active, "
            + "must_change_password, failed_logins, locked_until, created_at, ui_variant";

    private final JdbcClient jdbc;

    public UserRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    private static OffsetDateTime odt(Instant i) {
        return i == null ? null : OffsetDateTime.ofInstant(i, ZoneOffset.UTC);
    }

    private static Row map(java.sql.ResultSet rs, int n) throws java.sql.SQLException {
        OffsetDateTime locked = rs.getObject("locked_until", OffsetDateTime.class);
        return new Row(rs.getLong("id"), rs.getString("login"), rs.getString("display_name"),
                rs.getString("department"), rs.getString("password_hash"), Role.valueOf(rs.getString("role")),
                rs.getBoolean("active"), rs.getBoolean("must_change_password"), rs.getInt("failed_logins"),
                locked == null ? null : locked.toInstant(), rs.getObject("created_at", OffsetDateTime.class).toInstant(),
                rs.getString("ui_variant"));
    }

    public Optional<Row> findById(long id) {
        return jdbc.sql("select " + COLUMNS + " from app_user where id = ?").param(id).query(UserRepository::map)
                .optional();
    }

    public Optional<Row> findByLogin(String login) {
        return jdbc.sql("select " + COLUMNS + " from app_user where login = ?").param(login)
                .query(UserRepository::map).optional();
    }

    public List<Row> findAll() {
        return jdbc.sql("select " + COLUMNS + " from app_user order by login").query(UserRepository::map).list();
    }

    /** What every signed-in user may see of an account: enough to show and pick a name. */
    public record UserRef(long id, String login, String displayName, String department, boolean active) {}

    public record NameThen(long id, String name) {}

    /** UserLookupController.names: from the USER_UPDATE rows of audit_log that set a display name (UserService.update). */
    public List<NameThen> namesAt(java.time.Instant at) {
        return jdbc.sql("""
                select u.id, coalesce(
                  (select a.detail ->> 'displayName' from audit_log a where a.action = 'USER_UPDATE' and a.detail ->> 'target' = u.login
                     and a.detail -> 'displayName' is not null and a.at <= ? order by a.at desc, a.id desc limit 1),
                  case when not exists (select 1 from audit_log a where a.action = 'USER_UPDATE' and a.detail ->> 'target' = u.login
                     and a.detail -> 'displayName' is not null) then u.display_name end) as name
                from app_user u""")
                .param(java.sql.Timestamp.from(at))
                .query((rs, n) -> new NameThen(rs.getLong("id"), rs.getString("name"))).list().stream()
                .filter(r -> r.name() != null).toList();
    }

    private static UserRef ref(java.sql.ResultSet rs, int n) throws java.sql.SQLException {
        return new UserRef(rs.getLong("id"), rs.getString("login"), rs.getString("display_name"),
                rs.getString("department"), rs.getBoolean("active"));
    }

    /** Every user, inactive ones too (old owners keep their names), by display name. */
    public List<UserRef> refs() {
        return jdbc.sql("select id, login, display_name, department, active from app_user order by display_name, id")
                .query(UserRepository::ref).list();
    }

    /** Active users whose login or display name contains {@code q}, ignoring case. */
    public List<UserRef> searchActive(String q, int limit) {
        return searchActive(q, null, false, limit);
    }

    /**
     * Active users matching login or name. With {@code itemId}, the people who wrote on that item come first (its owner,
     * who wrote or changed it in the app, who wrote in its document, who commented on it), then those assigned its 업무,
     * then the rest; by name within each. An Excel import writes nothing on the importer's part. The writers are read once,
     * not per person: a document holds up to 10,000 updates. {@code askable}: only those a 확인요청 may ask, not a 조회 user.
     */
    public List<UserRef> searchActive(String q, Long itemId, boolean askable, int limit) {
        return jdbc.sql("""
                with recursive wrote as materialized (
                  select unnest(owner_ids) as id from item where id = :item
                  union select h.changed_by from item_history h where h.item_id = :item
                    and not exists (select 1 from import_batch b where b.batch_id = h.batch_id)
                  union select d.user_id from doc_update d where d.item_id = :item
                  union select unnest(s.people) from doc_snapshot s where s.item_id = :item
                  union select c.author_id from comment_thread t join comment c on c.thread_id = t.id
                    where t.item_id = :item and c.deleted_at is null),
                above(id) as (
                  select biz_id from item where id = :item and biz_id is not null
                  union select b.parent_id from biz b join above a on b.id = a.id where b.parent_id is not null)
                select u.id, u.login, u.display_name, u.department, u.active from app_user u
                where u.active and (not :askable or u.role <> all(:readers))
                  and (strpos(lower(u.login), lower(:q)) > 0 or strpos(lower(u.display_name), lower(:q)) > 0)
                order by case
                  when u.id in (select id from wrote) then 0
                  when exists (select 1 from user_biz b where b.user_id = u.id and b.biz_id in (select id from above)) then 1
                  else 2 end, u.display_name, u.id
                limit :limit""")
                .param("q", q).param("item", itemId, java.sql.Types.BIGINT).param("askable", askable).param("readers", Role.readers())
                .param("limit", limit)
                .query(UserRepository::ref).list();
    }

    /** The logins an account or a 회원 가입 request holds. */
    public Set<String> existingLogins(Set<String> logins) {
        if (logins.isEmpty()) return Set.of();
        return jdbc.sql("select login from app_user where login = any (:l) union select login from signup_request where login = any (:l)")
                .param("l", logins.toArray(String[]::new)).query(String.class).list().stream().collect(Collectors.toSet());
    }

    /** The 업무 ids assigned to the user. */
    public Set<Long> bizIds(long userId) {
        return Set.copyOf(jdbc.sql("select biz_id from user_biz where user_id = ?").param(userId).query(Long.class).list());
    }

    /** The 업무 the user works in: those assigned and every one under them. */
    public Set<Long> heldBizIds(long userId) {
        return Set.copyOf(jdbc.sql("""
                with recursive held(id) as (
                  select biz_id from user_biz where user_id = ?
                  union select b.id from biz b join held h on b.parent_id = h.id)
                select id from held""").param(userId).query(Long.class).list());
    }

    public boolean noUsers() {
        return jdbc.sql("select count(*) from app_user").query(Long.class).single() == 0;
    }

    /**
     * Returns the new id; a login an account or a 회원 가입 request holds raises DuplicateKeyException (approving a
     * request deletes it first, SignupService).
     */
    public long insert(String login, String displayName, String department, String passwordHash, Role role,
            boolean mustChange) {
        return jdbc.sql("""
                insert into app_user (login, display_name, department, password_hash, role, must_change_password)
                select ?, ?, ?, ?, ?, ? where not exists (select 1 from signup_request where login = ?) returning id""")
                .param(login).param(displayName).param(department).param(passwordHash).param(role.name())
                .param(mustChange).param(login).query(Long.class).optional()
                .orElseThrow(() -> new org.springframework.dao.DuplicateKeyException("a signup request holds " + login));
    }

    public void updateProfile(long id, String displayName, String department, Role role, boolean active) {
        jdbc.sql("update app_user set display_name = ?, department = ?, role = ?, active = ? where id = ?")
                .param(displayName).param(department).param(role.name()).param(active).param(id).update();
    }

    /** The screens the user gets: A or B (the A/B test). */
    public void setVariant(long id, String variant) {
        jdbc.sql("update app_user set ui_variant = ? where id = ?").param(variant).param(id).update();
    }

    /** A, B, or A for no such user. */
    public String variant(long id) {
        return jdbc.sql("select ui_variant from app_user where id = ?").param(id).query(String.class).optional().orElse("A");
    }

    public void setPassword(long id, String hash, boolean mustChange) {
        jdbc.sql("""
                update app_user set password_hash = ?, must_change_password = ?, failed_logins = 0, locked_until = null
                where id = ?""").param(hash).param(mustChange).param(id).update();
    }

    public void setMustChange(String login, boolean mustChange) {
        jdbc.sql("update app_user set must_change_password = ? where login = ?").param(mustChange).param(login).update();
    }

    public void resetFailures(long id) {
        jdbc.sql("update app_user set failed_logins = 0, locked_until = null where id = ?").param(id).update();
    }

    /**
     * Reserves one login attempt atomically, before the password is checked: counts it, and locks the account when
     * the count reaches {@code max}. An expired lock starts again from a clean counter. Returns empty when the
     * account is locked right now (no attempt is reserved).
     */
    public Optional<Integer> reserveAttempt(long id, int max, Instant now, Instant lockUntil) {
        return jdbc.sql("""
                update app_user set
                  failed_logins = case when locked_until is not null and locked_until <= :now then 1
                                       else failed_logins + 1 end,
                  locked_until = case when (case when locked_until is not null and locked_until <= :now then 1
                                                 else failed_logins + 1 end) >= :max then :until else null end
                where id = :id and (locked_until is null or locked_until <= :now)
                returning failed_logins""")
                .param("now", odt(now)).param("max", max).param("until", odt(lockUntil)).param("id", id)
                .query(Integer.class).optional();
    }
}
