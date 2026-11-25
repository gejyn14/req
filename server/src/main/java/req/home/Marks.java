package req.home;

import java.time.Clock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.item.ItemLabel;
import req.matrix.LiveItems;
import req.meta.ItemType;

/**
 * Each user's 최근 본 항목 and 고정 ({@code user_item_mark}): an item's detail opening marks it RECENT, the newest
 * {@value #RECENT} kept; 고정 is the user's toggle. Read back for the home and Mod+K, live items only.
 */
@Service
public class Marks {

    static final int RECENT = 20;

    /** What Mod+K lists before anything is typed: 고정 first, then the recent ones not pinned, newest first. */
    public record Listed(List<Marked> pinned, List<Marked> recent) {}

    public record Marked(ItemLabel item, String status, Instant at) {}

    /** What opening the detail tells it. */
    public record Seen(boolean pinned) {}

    private final JdbcClient jdbc;
    private final Clock clock;

    public Marks(JdbcClient jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    /**
     * The item's detail opened: it goes to the top of the user's recent ones, unless it is there already (nothing is
     * written then). 404 for an item deleted or not there.
     */
    @Transactional
    public Seen seen(UserPrincipal u, long itemId) {
        Opened o = jdbc.sql("""
                select i.deleted_at is null as live,
                  exists (select 1 from user_item_mark k where k.user_id = ? and k.item_id = i.id and k.kind = 'PIN') as pinned,
                  i.id is not distinct from (select m.item_id from user_item_mark m where m.user_id = ? and m.kind = 'RECENT'
                    order by m.at desc, m.item_id desc limit 1) as newest
                from item i where i.id = ?""")
                .param(u.id()).param(u.id()).param(itemId)
                .query((rs, n) -> new Opened(rs.getBoolean("live"), rs.getBoolean("pinned"), rs.getBoolean("newest"))).optional()
                .filter(Opened::live).orElseThrow(Marks::notFound);
        if (o.newest()) return new Seen(o.pinned());
        OffsetDateTime now = clock.instant().atOffset(ZoneOffset.UTC);
        int n = jdbc.sql("""
                insert into user_item_mark (user_id, item_id, kind, at) select ?, i.id, 'RECENT', ? from item i where i.id = ? and i.deleted_at is null
                on conflict (user_id, kind, item_id) do update set at = excluded.at""")
                .param(u.id()).param(now).param(itemId).update();
        if (n == 0) throw notFound();
        jdbc.sql("""
                delete from user_item_mark m where m.user_id = ? and m.kind = 'RECENT' and m.item_id not in
                  (select k.item_id from user_item_mark k where k.user_id = ? and k.kind = 'RECENT' order by k.at desc, k.item_id desc limit ?)""")
                .param(u.id()).param(u.id()).param(RECENT).update();
        return new Seen(o.pinned());
    }

    private record Opened(boolean live, boolean pinned, boolean newest) {}

    /** Whether the user pinned the item; reading it marks nothing. */
    @Transactional(readOnly = true)
    public Seen pinned(UserPrincipal u, long itemId) {
        return new Seen(pinned(u.id(), itemId));
    }

    /** 고정 on or off; doing it twice changes nothing. 404 for an item deleted or not there. */
    @Transactional
    public Seen pin(UserPrincipal u, long itemId, boolean on) {
        if (on) {
            int n = jdbc.sql("""
                    insert into user_item_mark (user_id, item_id, kind, at) select ?, i.id, 'PIN', ? from item i where i.id = ? and i.deleted_at is null
                    on conflict (user_id, kind, item_id) do nothing""")
                    .param(u.id()).param(clock.instant().atOffset(ZoneOffset.UTC)).param(itemId).update();
            if (n == 0 && !pinned(u.id(), itemId)) throw notFound();
        } else {
            jdbc.sql("delete from user_item_mark where user_id = ? and item_id = ? and kind = 'PIN'").param(u.id()).param(itemId).update();
        }
        return new Seen(on);
    }

    @Transactional(readOnly = true)
    public Listed listed(UserPrincipal u, long projectId) {
        List<Marked> pinned = new ArrayList<>();
        List<Marked> recent = new ArrayList<>();
        Set<Long> pins = new HashSet<>();
        jdbc.sql("select i.id, i.item_type, i.code, i.name, i.status, m.kind, m.at from user_item_mark m join item i on i.id = m.item_id"
                + " left join item p on p.id = i.parent_id where m.user_id = ? and " + LiveItems.WHERE
                + " order by m.kind = 'PIN' desc, m.at desc, m.item_id desc")
                .param(u.id()).param(projectId)
                .query(rs -> {
                    Marked m = new Marked(new ItemLabel(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"),
                            rs.getString("name")), rs.getString("status"), rs.getObject("at", OffsetDateTime.class).toInstant());
                    if ("PIN".equals(rs.getString("kind"))) {
                        pinned.add(m);
                        pins.add(m.item().id());
                    } else if (!pins.contains(m.item().id())) {
                        recent.add(m);
                    }
                });
        return new Listed(pinned, recent);
    }

    private boolean pinned(long userId, long itemId) {
        return jdbc.sql("select exists (select 1 from user_item_mark where user_id = ? and item_id = ? and kind = 'PIN')")
                .param(userId).param(itemId).query(Boolean.class).single();
    }

    private static ApiException notFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "항목을 찾을 수 없습니다.");
    }
}
