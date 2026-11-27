package req.status;

import java.time.LocalDate;
import java.util.List;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.matrix.Gap;
import req.meta.ItemType;

/** The 현황 and the 주간 보고 over REST: read-only, open to everyone signed in, as the lists they count are. */
@RestController
class StatusController {

    private final StatusService status;

    StatusController(StatusService status) {
        this.status = status;
    }

    /**
     * {@code biz} may repeat; none is every 업무. {@code weeks}: how far back the trend goes. {@code compare}: the record
     * to set beside now ({@link ComparePoint}).
     */
    @GetMapping("/api/projects/{p}/status")
    StatusView status(@PathVariable long p, @RequestParam(required = false) List<Long> biz, @RequestParam(required = false) Long system,
            @RequestParam(defaultValue = "8") int weeks, @RequestParam(required = false) String compare) {
        return status.status(p, status.scope(p, biz, system), weeks, status.comparePoint(compare));
    }

    @GetMapping("/api/projects/{p}/status/gaps/{gap}")
    StatusView.GapIds gapIds(@PathVariable long p, @PathVariable Gap gap, @RequestParam ItemType type) {
        return status.gapIds(p, gap, type);
    }

    /** {@code week}: any day of it; none is the last full week. */
    @GetMapping("/api/projects/{p}/status/weekly")
    WeeklyReport weekly(@PathVariable long p, @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate week,
            @RequestParam(required = false) List<Long> biz) {
        return status.weekly(p, status.week(week), status.scope(p, biz, null), StatusService.CHANGES_SHOWN, StatusService.WAITING_SHOWN);
    }
}
