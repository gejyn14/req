package req.doc;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.support.IntegrationTest;
import req.support.TestSession;

/**
 * 버전 기록 thins out: every version of the last 7 days stays, then the last of each day up to 90 days, then the last
 * of each week; the newest, and one a restore came from in the last 7 days, always stay.
 */
class DocThinningTest extends IntegrationTest {

    private static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");
    /** The history's now: a Thursday noon in Seoul. */
    private static final ZonedDateTime NOW = ZonedDateTime.of(2026, 11, 26, 12, 0, 0, 0, SEOUL);
    private static final int BYTES = 1_000;

    @Autowired DocThinner thinner;
    @Autowired ItemService items;
    @Autowired UserDirectory directory;

    private UserPrincipal admin;
    private long p;
    private String biz;
    private long bizId;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        biz = "T" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        jdbc.sql("""
                insert into biz (project_id, code, name, sort_key)
                values (?, ?, ?, lpad((select count(*) + 1 from biz where project_id = ?)::text, 8, '0'))""")
                .param(p).param(biz).param(biz).param(p).update();
        bizId = jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(biz).query(Long.class).single();
    }

    private long screen() {
        Map<String, Object> values = new HashMap<>();
        values.put("name", "버전 많은 화면");
        values.put("biz", bizId);
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        long id = r.createdIds().getFirst();
        jdbc.sql("insert into doc (item_id) values (?)").param(id).update();
        return id;
    }

    /** A version whose updates ended at {@code at} and that was kept a minute later. */
    private long version(long item, long seq, ZonedDateTime at) {
        return jdbc.sql("""
                insert into doc_snapshot (item_id, seq, data, state_vector, made_by, made_at, people, first_at, last_at)
                values (?, ?, ?, ?, ?, ?, ?::bigint[], ?, ?) returning id""")
                .param(item).param(seq).param(new byte[BYTES]).param(new byte[] {0}).param(admin.id()).param(at.plusMinutes(1).toOffsetDateTime())
                .param("{" + admin.id() + "}").param(at.minusMinutes(5).toOffsetDateTime()).param(at.toOffsetDateTime())
                .query(Long.class).single();
    }

    private void restoredFrom(long version, ZonedDateTime at) {
        jdbc.sql("update doc_snapshot set restored_at = ? where id = ?").param(at.toOffsetDateTime()).param(version).update();
    }

    private Set<Long> left(long item) {
        return Set.copyOf(jdbc.sql("select id from doc_snapshot where item_id = ?").param(item).query(Long.class).list());
    }

    private static ZonedDateTime at(LocalDate day, int hour) {
        return day.atTime(hour, 0).atZone(SEOUL);
    }

    @Test
    void aHistoryOf200DaysKeepsTheWeekTheLastOfEachDayTo90DaysAndTheLastOfEachWeekBefore() {
        long item = screen();
        LocalDate today = NOW.toLocalDate();
        Map<ZonedDateTime, Long> ids = new LinkedHashMap<>();
        long seq = 0;
        for (int d = 199; d >= 0; d--) {
            for (int hour : new int[] {9, 13, 18}) {
                ZonedDateTime t = at(today.minusDays(d), hour);
                if (!t.isAfter(NOW)) ids.put(t, version(item, ++seq, t));
            }
        }
        assertThat(ids).hasSize(598);
        restoredFrom(ids.get(at(today.minusDays(150), 13)), NOW.minusDays(2));
        restoredFrom(ids.get(at(today.minusDays(120), 9)), NOW.minusDays(10));

        Set<ZonedDateTime> expected = new HashSet<>();
        ids.keySet().stream().filter(t -> !t.isBefore(NOW.minusDays(7))).forEach(expected::add);
        for (int d = 8; d <= 90; d++) expected.add(at(today.minusDays(d), 18));
        for (LocalDate sunday = LocalDate.of(2026, 5, 17); !sunday.isAfter(LocalDate.of(2026, 8, 23)); sunday = sunday.plusWeeks(1)) {
            assertThat(sunday.getDayOfWeek()).isEqualTo(DayOfWeek.SUNDAY);
            expected.add(at(sunday, 18));
        }
        expected.add(at(today.minusDays(150), 13));
        assertThat(expected).as("21 this week, 83 days, 15 weeks, 1 restored from").hasSize(120);

        DocThinner.Thinned r = thinner.thin(List.of(item), NOW.toInstant());

        Set<Long> keep = new HashSet<>();
        expected.forEach(t -> keep.add(ids.get(t)));
        assertThat(left(item)).isEqualTo(keep);
        assertThat(left(item)).as("one more than 7 days old, before the last of its day")
                .doesNotContain(ids.get(at(today.minusDays(7), 9)))
                .as("the last of its day, but 90 days and 18 hours old and not the last of its week")
                .doesNotContain(ids.get(at(today.minusDays(91), 18)))
                .as("a restore came from it 10 days ago").doesNotContain(ids.get(at(today.minusDays(120), 9)));
        assertThat(r.versions()).isEqualTo(598 - 120);
        assertThat(r.bytes()).isEqualTo((598 - 120) * (BYTES + 1L));

        assertThat(thinner.thin(List.of(item), NOW.toInstant()).versions()).as("a second run finds nothing").isZero();
        Set<Long> before = left(item);
        assertThat(thinner.thin(List.of(item), NOW.plusDays(1).toInstant()).versions()).isEqualTo(3);
        assertThat(before).as("a day later: two now past 7 days, not the last of their day; one now past 90, not the last of its week")
                .containsAll(Set.of(ids.get(at(today.minusDays(7), 13)), ids.get(at(today.minusDays(6), 9)), ids.get(at(today.minusDays(90), 18))));
        assertThat(left(item)).doesNotContain(ids.get(at(today.minusDays(7), 13)), ids.get(at(today.minusDays(6), 9)),
                ids.get(at(today.minusDays(90), 18))).hasSize(117);
    }

    @Test
    void theNewestStaysHoweverOldAndARestoreMarkedMeanwhileSurvives() {
        long item = screen();
        ZonedDateTime monday = at(LocalDate.of(2026, 5, 11), 10);
        long first = version(item, 1, monday);
        long newest = version(item, 2, monday.plusHours(1));
        assertThat(thinner.thin(List.of(item), NOW.toInstant()).versions()).isEqualTo(1);
        assertThat(left(item)).containsExactly(newest);
        assertThat(first).isNotEqualTo(newest);

        long other = screen();
        long old = version(other, 1, monday);
        version(other, 2, monday.plusHours(1));
        restoredFrom(old, NOW.minusHours(1));
        assertThat(thinner.thin(List.of(other), NOW.toInstant()).versions()).isZero();
        assertThat(thinner.thin(List.of(other), NOW.plusDays(8).toInstant()).versions()).as("8 days after the restore").isEqualTo(1);
    }

    @Test
    void aRestoreMarksTheVersionItCameFromAndOnlyAWriterMayMarkIt() {
        long item = screen();
        long v = version(item, 1, NOW.minusDays(100));
        version(item, 2, NOW.minusDays(1));
        TestSession writer = user(Role.BA, biz);
        String path = "/api/items/" + item + "/document/versions/" + v + "/restored";

        assertThat(user(Role.VIEWER).post(path, Map.of()).status()).isEqualTo(403);
        assertThat(jdbc.sql("select restored_at is null from doc_snapshot where id = ?").param(v).query(Boolean.class).single()).isTrue();
        assertThat(writer.post("/api/items/" + item + "/document/versions/999999999/restored", Map.of()).status()).isEqualTo(404);

        assertThat(writer.post(path, Map.of()).status()).isEqualTo(204);
        Instant marked = jdbc.sql("select restored_at from doc_snapshot where id = ?").param(v).query(OffsetDateTime.class).single().toInstant();
        assertThat(marked).isEqualTo(clock.instant().truncatedTo(ChronoUnit.MICROS));
    }
}
