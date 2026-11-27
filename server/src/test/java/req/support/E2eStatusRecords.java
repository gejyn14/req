package req.support;

import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Set;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.status.SeoulWeek;
import req.status.StatusService;
import tools.jackson.databind.json.JsonMapper;

/**
 * The e2e server only (bootTestRun with the e2e profile; never in the jar): keeps the project's numbers now as the night
 * record of a past day, replacing it, since a browser test cannot wait a week for 비교 기준 지난주 to have a record.
 */
@RestController
@Profile("e2e")
class E2eStatusRecords {

    private final StatusService status;
    private final JdbcClient jdbc;
    private final JsonMapper json;

    E2eStatusRecords(StatusService status, JdbcClient jdbc, JsonMapper json) {
        this.status = status;
        this.jdbc = jdbc;
        this.json = json;
    }

    @PostMapping("/api/e2e/projects/{p}/status-records")
    void keepNight(@PathVariable long p, @RequestParam LocalDate day) {
        String numbers = json.writeValueAsString(status.numbers(p, Set.of()));
        jdbc.sql("""
                insert into status_record (project_id, day, taken_at, numbers) values (?, ?, ?, ?::jsonb)
                on conflict (project_id, day) where baseline_id is null do update set taken_at = excluded.taken_at, numbers = excluded.numbers""")
                .param(p).param(day).param(day.atTime(0, 5).atZone(SeoulWeek.SEOUL).toOffsetDateTime().withOffsetSameInstant(ZoneOffset.UTC))
                .param(numbers).update();
    }
}
