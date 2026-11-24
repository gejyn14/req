package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/** Review focus: two writers on one row, different fields — neither overwrites the other. */
class ConcurrentEditTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    @Test
    void sameRowDifferentFieldsBothSurvive() throws Exception {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("C" + UUID.randomUUID().toString().substring(0, 8), "동시", null);
        long id = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, Map.of())), List.of(), List.of(),
                List.of(), List.of())).createdIds().get(0);

        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            List<Future<List<Rejection>>> runs = new ArrayList<>();
            for (String[] side : new String[][] {{"name", "A-"}, {"fields.content", "B-"}}) {
                runs.add(pool.submit(() -> {
                    start.await();
                    var rejected = new ArrayList<Rejection>();
                    for (int i = 0; i < 50; i++) {
                        BatchResult r = items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(id, side[0], side[1] + i)),
                                List.of(), List.of(), List.of()));
                        rejected.addAll(r.rejected());
                    }
                    return rejected;
                }));
            }
            start.countDown();
            for (Future<List<Rejection>> f : runs) assertThat(f.get(60, TimeUnit.SECONDS)).isEmpty();
        } finally {
            pool.shutdownNow();
        }

        ItemDto d = items.get(id);
        assertThat(d.name()).isEqualTo("A-49");
        assertThat(d.fields()).containsEntry("content", "B-49");
        assertThat(d.version()).isEqualTo(101);
        assertThat(jdbc.sql("select count(*) from item_history where item_id = ? and op = 'UPDATE'").param(id).query(Long.class).single())
                .isEqualTo(100L);
    }
}
