package req.usage;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.context.event.EventListener;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
import req.auth.SessionUserFilter;
import req.auth.UserPrincipal;
import req.project.BizAssigned;

/**
 * Who used req on which day: the first signed-in API request of a user each Seoul day writes a user_day row. The day last
 * written for each user is kept here, so a user costs one insert a day and no other request writes. A restart forgets
 * it, and the next request's insert finds the row already there. The row holds the 업무 the person had at the end of
 * that day, which 사용 현황 counts the day under: those of its first request, then of each assignment made that day.
 */
@Component
public class ActiveDays implements HandlerInterceptor, WebMvcConfigurer {

    static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");

    private final JdbcClient jdbc;
    private final Clock clock;
    private final Map<Long, LocalDate> written = new ConcurrentHashMap<>();

    ActiveDays(JdbcClient jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(this).addPathPatterns("/api/**");
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        if (request.getAttribute(SessionUserFilter.PRINCIPAL_ATTRIBUTE) instanceof UserPrincipal p) seen(p.id());
        return true;
    }

    void seen(long userId) {
        LocalDate today = today();
        if (today.equals(written.put(userId, today))) return;
        try {
            jdbc.sql("insert into user_day (user_id, day, biz_ids) values (?, ?, " + ASSIGNED + ") on conflict do nothing").param(userId)
                    .param(today).param(userId).update();
        } catch (RuntimeException e) {
            written.remove(userId, today);
            throw e;
        }
    }

    /** In the assignment's transaction: a day already signed in on takes the 업무 now. */
    @EventListener
    void assigned(BizAssigned e) {
        jdbc.sql("update user_day set biz_ids = " + ASSIGNED + " where user_id = ? and day = ?").param(e.userId()).param(e.userId()).param(today())
                .update();
    }

    /** The 업무 a user is assigned to now; binds the user id. */
    private static final String ASSIGNED = "coalesce((select array_agg(biz_id order by biz_id) from user_biz where user_id = ?), '{}')";

    private LocalDate today() {
        return LocalDate.ofInstant(clock.instant(), SEOUL);
    }
}
