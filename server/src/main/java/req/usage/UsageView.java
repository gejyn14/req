package req.usage;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import req.auth.Role;
import req.meta.ItemType;

/**
 * Whether people use req: the Seoul days {@code from} to {@code to} (30, today last) for the counts by day, and the
 * project as it is now for {@code accounts} and {@code biz}. A day and role, or day and 업무, with nothing is left out of
 * the lists by day.
 * {@code confirmResponseTime} (확인 응답 시간) stays null until the 확인 workflow exists to measure it.
 */
public record UsageView(LocalDate from, LocalDate to, List<Accounts> accounts, List<DayCount> activeUsers, List<BizDay> bizActive,
        List<Created> created, List<DayCount> comments, List<BizUsage> biz, Object confirmResponseTime) {

    /** The active accounts of one role, and how many of them have never made a signed-in request. */
    public record Accounts(Role role, long accounts, long neverSignedIn) {}

    /** Users of one role active on one day, or comments they wrote that day. */
    public record DayCount(LocalDate day, Role role, long count) {}

    /**
     * The people assigned to one 업무 who were active on one day; one assigned to two 업무 counts in each. {@code bizId}
     * null: the active accounts assigned to none (PM, 관리자, most 조회).
     */
    public record BizDay(LocalDate day, Long bizId, long count) {}

    /** Items of one type that people of one role created on one day: written in req, and brought in by an Excel import. */
    public record Created(LocalDate day, Role role, ItemType type, long written, long imported) {}

    /**
     * One 업무, or the items with none ({@code bizId} null, listed last and only when it has items): its live items, those
     * with a required field empty (문서화 미완료, as the 추적표 counts them), its last item change or comment, and the active
     * accounts assigned to it.
     */
    public record BizUsage(Long bizId, String code, String name, long items, long undocumented, Instant lastActivity, long assigned) {}
}
