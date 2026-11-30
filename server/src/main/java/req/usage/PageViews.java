package req.usage;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.auth.Capability;
import req.auth.UserPrincipal;
import req.common.ApiException;

/**
 * Page views for the A/B test: the web posts one per page it opens, counted by Seoul day, user, the user's variant and the
 * kind of page. {@link Capability#USAGE} reads the counts of a period.
 */
@RestController
public class PageViews {

    /** The kinds of page the web tells apart. */
    public static final String KINDS = "home|search|owner|item|list|write|status|other";

    public record View(@NotNull(message = "화면 종류가 없습니다.") @Pattern(regexp = KINDS, message = "알 수 없는 화면 종류입니다.") String page) {}

    /** One variant's views of one kind of page in the period, and how many people made them. */
    public record Count(String variant, String page, long views, long users) {}

    /** The longest period one read covers. */
    static final int MAX_DAYS = 366;

    private final JdbcClient jdbc;
    private final Clock clock;

    PageViews(JdbcClient jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    @PostMapping("/api/usage/page-views")
    Map<String, Object> record(UserPrincipal me, @Valid @RequestBody View v) {
        jdbc.sql("""
                insert into page_view (day, user_id, variant, page, count)
                select ?, u.id, u.ui_variant, ?, 1 from app_user u where u.id = ?
                on conflict (day, user_id, variant, page) do update set count = page_view.count + 1""")
                .param(LocalDate.ofInstant(clock.instant(), ActiveDays.SEOUL)).param(v.page()).param(me.id()).update();
        return Map.of();
    }

    /** Seoul days {@code from} to {@code to}, both in; by variant, then page kind. */
    @GetMapping("/api/admin/usage/page-views")
    List<Count> counts(UserPrincipal me, @RequestParam LocalDate from, @RequestParam LocalDate to) {
        me.require(Capability.USAGE);
        if (to.isBefore(from) || from.plusDays(MAX_DAYS).isBefore(to)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "기간은 하루에서 1년 사이로 고르세요.");
        }
        return jdbc.sql("""
                select variant, page, sum(count), count(distinct user_id) from page_view where day between ? and ?
                group by variant, page order by variant, page""")
                .param(from).param(to)
                .query((rs, n) -> new Count(rs.getString(1), rs.getString(2), rs.getLong(3), rs.getLong(4))).list();
    }
}
