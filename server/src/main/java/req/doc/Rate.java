package req.doc;

/**
 * So many events a second with a burst on top, as a theoretical arrival time (GCRA): each event pushes the time on by
 * one interval, and an event is early when that time runs more than the burst ahead of now. Thread-safe.
 */
final class Rate {

    private final long intervalNanos;
    private final long burstNanos;
    private long tat;

    Rate(double perSecond, int burst) {
        this.intervalNanos = (long) (1_000_000_000L / perSecond);
        this.burstNanos = intervalNanos * burst;
        this.tat = System.nanoTime();
    }

    /** Takes one event if it is not early; an early one is not counted. */
    synchronized boolean tryTake(long now) {
        long t = Math.max(tat, now);
        if (t - now > burstNanos) return false;
        tat = t + intervalNanos;
        return true;
    }

    /** Takes one event and says how long to wait before it is due (0: now). */
    synchronized long reserve(long now) {
        long t = Math.max(tat, now);
        tat = t + intervalNanos;
        return Math.max(0, t - now - burstNanos);
    }
}
