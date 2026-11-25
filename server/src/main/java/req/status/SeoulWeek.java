package req.status;

import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;

/** A week as the reports count it: from Monday 00:00 to the next Monday 00:00 in Asia/Seoul. */
public record SeoulWeek(LocalDate monday) {

    public static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");

    public SeoulWeek {
        if (monday.getDayOfWeek() != DayOfWeek.MONDAY) throw new IllegalArgumentException("not a Monday: " + monday);
    }

    /** The week the day is in. */
    public static SeoulWeek of(LocalDate day) {
        return new SeoulWeek(day.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)));
    }

    public static SeoulWeek of(Instant t) {
        return of(LocalDate.ofInstant(t, SEOUL));
    }

    public Instant from() {
        return monday.atStartOfDay(SEOUL).toInstant();
    }

    public Instant to() {
        return monday.plusWeeks(1).atStartOfDay(SEOUL).toInstant();
    }

    public SeoulWeek minus(int weeks) {
        return new SeoulWeek(monday.minusWeeks(weeks));
    }

    public LocalDate sunday() {
        return monday.plusDays(6);
    }
}
