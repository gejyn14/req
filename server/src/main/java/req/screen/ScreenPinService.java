package req.screen;

import java.time.Clock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserPrincipal;
import req.comment.CommentService;
import req.comment.ThreadView;
import req.common.ApiException;
import req.item.ItemService;
import req.meta.ItemType;
import req.project.Permissions;

/**
 * Pins on a screen's HTML: a requirement (a 요청, a 명세) or a comment thread at a spot of one of its pages. A
 * requirement has one spot per screen; placing it again moves it.
 */
@Service
public class ScreenPinService {

    static final int MAX_SELECTOR = 2000;

    /**
     * Where on the screen: the version and page it was placed on, the element clicked ({@code selector}, and where in
     * it as fractions {@code fx}, {@code fy}) and the spot in page pixels for when the element is not there.
     */
    public record Spot(int version, String page, String selector, Double fx, Double fy, double x, double y) {}

    /** A pin with what it holds: a requirement's type, code, name and status, or a thread's id. */
    public record Pin(long id, Long itemId, String itemType, String code, String name, String status, Long threadId, long createdBy,
            int version, String page, String selector, Double fx, Double fy, double x, double y) {}

    public record CommentPin(Pin pin, ThreadView thread) {}

    private record PinRow(long id, long screenId, Long itemId, Long threadId, long createdBy) {}

    private final JdbcClient jdbc;
    private final ItemService items;
    private final CommentService comments;
    private final Permissions permissions;
    private final Clock clock;
    private final TransactionTemplate tx;

    public ScreenPinService(JdbcClient jdbc, ItemService items, CommentService comments, Permissions permissions, Clock clock,
            PlatformTransactionManager txManager) {
        this.jdbc = jdbc;
        this.items = items;
        this.comments = comments;
        this.permissions = permissions;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    /** The screen's pins, oldest first, leaving out those of deleted requirements. */
    public List<Pin> pins(long screenId) {
        screenProject(screenId);
        return jdbc.sql(SELECT + " where s.screen_id = ? and (s.item_id is null or i.deleted_at is null) order by s.id")
                .param(screenId).query((rs, n) -> pin(rs)).list();
    }

    /** Places the requirement on the screen, or moves it there; for who may change the requirement or the screen. */
    public Pin placeItem(UserPrincipal u, long screenId, long itemId, Spot spot) {
        long project = screenProject(screenId);
        var item = jdbc.sql("select project_id, item_type from item where id = ? and deleted_at is null").param(itemId)
                .query((rs, n) -> new Object[] {rs.getLong(1), rs.getString(2)}).optional()
                .orElseThrow(() -> notFound("항목을 찾을 수 없습니다."));
        if ((long) item[0] != project || item[1].equals(ItemType.SCREEN.name())) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "NOT_PINNABLE", "이 화면에 핀으로 꽂을 수 없는 항목입니다.");
        }
        if (!items.canRewrite(u, itemId) && !items.canRewrite(u, screenId)) throw Permissions.forbidden();
        Spot s = valid(spot);
        return tx.execute(status -> {
            long html = htmlId(screenId, s.version());
            long id = jdbc.sql("""
                    insert into screen_pin (screen_id, item_id, html_id, page, selector, fx, fy, x, y, created_by, created_at)
                    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    on conflict (screen_id, item_id) where item_id is not null do update set html_id = excluded.html_id,
                      page = excluded.page, selector = excluded.selector, fx = excluded.fx, fy = excluded.fy, x = excluded.x, y = excluded.y
                    returning id""")
                    .param(screenId).param(itemId).param(html).param(s.page()).param(s.selector()).param(s.fx()).param(s.fy())
                    .param(s.x()).param(s.y()).param(u.id()).param(now()).query(Long.class).single();
            return pin(id).orElseThrow();
        });
    }

    /** A new comment thread on the screen, pinned at the spot. */
    public CommentPin comment(UserPrincipal u, long screenId, Spot spot, String body) {
        screenProject(screenId);
        if (!permissions.canComment(u)) throw Permissions.forbidden();
        Spot s = valid(spot);
        return tx.execute(status -> {
            long html = htmlId(screenId, s.version());
            ThreadView thread = comments.create(u, screenId, null, body);
            long id = jdbc.sql("""
                    insert into screen_pin (screen_id, thread_id, html_id, page, selector, fx, fy, x, y, created_by, created_at)
                    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id""")
                    .param(screenId).param(thread.id()).param(html).param(s.page()).param(s.selector()).param(s.fx()).param(s.fy())
                    .param(s.x()).param(s.y()).param(u.id()).param(now()).query(Long.class).single();
            return new CommentPin(pin(id).orElseThrow(), thread);
        });
    }

    public Pin move(UserPrincipal u, long pinId, Spot spot) {
        PinRow p = mayChange(u, pinId);
        Spot s = valid(spot);
        return tx.execute(status -> {
            long html = htmlId(p.screenId(), s.version());
            jdbc.sql("update screen_pin set html_id = ?, page = ?, selector = ?, fx = ?, fy = ?, x = ?, y = ? where id = ?")
                    .param(html).param(s.page()).param(s.selector()).param(s.fx()).param(s.fy()).param(s.x()).param(s.y()).param(pinId)
                    .update();
            return pin(pinId).orElseThrow();
        });
    }

    /** Takes the pin off the screen; the requirement or the thread stays. */
    public void remove(UserPrincipal u, long pinId) {
        mayChange(u, pinId);
        jdbc.sql("delete from screen_pin where id = ?").param(pinId).update();
    }

    /** A requirement's pin is for who may change it or the screen; a thread's, for who placed it or may change the screen. */
    private PinRow mayChange(UserPrincipal u, long pinId) {
        PinRow p = jdbc.sql("select id, screen_id, item_id, thread_id, created_by from screen_pin where id = ?").param(pinId)
                .query((rs, n) -> new PinRow(rs.getLong("id"), rs.getLong("screen_id"), rs.getObject("item_id", Long.class),
                        rs.getObject("thread_id", Long.class), rs.getLong("created_by")))
                .optional().orElseThrow(() -> notFound("핀을 찾을 수 없습니다."));
        boolean may = items.canRewrite(u, p.screenId())
                || (p.itemId() != null ? items.canRewrite(u, p.itemId()) : p.createdBy() == u.id());
        if (!may) throw Permissions.forbidden();
        return p;
    }

    private static final String SELECT = """
            select s.id, s.item_id, i.item_type, i.code, i.name, i.status, s.thread_id, s.created_by, h.version, s.page, s.selector,
                   s.fx, s.fy, s.x, s.y
            from screen_pin s join screen_html h on h.id = s.html_id left join item i on i.id = s.item_id""";

    private Optional<Pin> pin(long id) {
        return jdbc.sql(SELECT + " where s.id = ?").param(id).query((rs, n) -> pin(rs)).optional();
    }

    private static Pin pin(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new Pin(rs.getLong("id"), rs.getObject("item_id", Long.class), rs.getString("item_type"), rs.getString("code"),
                rs.getString("name"), rs.getString("status"), rs.getObject("thread_id", Long.class), rs.getLong("created_by"),
                rs.getInt("version"), rs.getString("page"), rs.getString("selector"), rs.getObject("fx", Double.class),
                rs.getObject("fy", Double.class), rs.getDouble("x"), rs.getDouble("y"));
    }

    private long screenProject(long screenId) {
        var row = jdbc.sql("select project_id, item_type from item where id = ? and deleted_at is null").param(screenId)
                .query((rs, n) -> new Object[] {rs.getLong(1), rs.getString(2)}).optional()
                .orElseThrow(() -> notFound("항목을 찾을 수 없습니다."));
        if (!row[1].equals(ItemType.SCREEN.name())) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "NOT_A_SCREEN", "화면에만 핀을 꽂을 수 있습니다.");
        }
        return (long) row[0];
    }

    private long htmlId(long screenId, int version) {
        return jdbc.sql("select id from screen_html where item_id = ? and version = ?").param(screenId).param(version)
                .query(Long.class).optional().orElseThrow(() -> notFound("화면 HTML의 그 판을 찾을 수 없습니다."));
    }

    private static Spot valid(Spot s) {
        String page = s == null ? null : ScreenHtmlService.clean(s.page()).orElse(null);
        boolean ok = page != null && Double.isFinite(s.x()) && Double.isFinite(s.y()) && Math.abs(s.x()) < 1e6 && Math.abs(s.y()) < 1e6
                && (s.selector() == null || s.selector().length() <= MAX_SELECTOR) && fraction(s.fx()) && fraction(s.fy());
        if (!ok) throw new ApiException(HttpStatus.BAD_REQUEST, "BAD_SPOT", "화면의 위치를 알 수 없습니다. 다시 찍어 주세요.");
        String selector = s.selector() == null || s.selector().isBlank() ? null : s.selector();
        return new Spot(s.version(), page, selector, selector == null ? null : s.fx(), selector == null ? null : s.fy(), s.x(), s.y());
    }

    private static boolean fraction(Double f) {
        return f == null || (Double.isFinite(f) && f >= -0.01 && f <= 1.01);
    }

    private OffsetDateTime now() {
        Instant t = clock.instant();
        return t.atOffset(ZoneOffset.UTC);
    }

    private static ApiException notFound(String message) {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
    }
}
