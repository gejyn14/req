package req.deck;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
class DeckRepository {

    record DeckRow(long id, long projectId, long bizId, String title, String kind, long createdBy, Long goalId) {}

    record GoalRow(long id, String code, String name) {}

    /** A version with who uploaded it; in {@link #decks}, a deck's newest one. */
    record VersionRow(long id, long deckId, int version, String fileName, String sha256, long size, int width, int height, int slides,
            String uploadedBy, Instant uploadedAt) {}

    /** {@code goal}: its live RFP 요구사항, null for none. */
    record SummaryRow(long id, long bizId, String title, String kind, GoalRow goal, VersionRow newest, int drawn) {}

    record SlideRow(int no, String title, String body, String notes, String boxes, boolean hidden, String image, String thumb, boolean failed) {}

    record SheetRow(int no, String name, boolean hidden, int rows, int cols, boolean truncated) {}

    private final JdbcClient jdbc;

    DeckRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    Optional<DeckRow> deck(long id) {
        return jdbc.sql("""
                select d.id, b.project_id, d.biz_id, d.title, d.kind, d.created_by, d.goal_id from deck d join biz b on b.id = d.biz_id
                where d.id = ? and d.deleted_at is null""").param(id)
                .query((rs, n) -> new DeckRow(rs.getLong("id"), rs.getLong("project_id"), rs.getLong("biz_id"), rs.getString("title"),
                        rs.getString("kind"), rs.getLong("created_by"), rs.getObject("goal_id", Long.class)))
                .optional();
    }

    /** The project's live decks, the newest upload first. */
    List<SummaryRow> decks(long projectId) {
        return jdbc.sql(VERSION_COLUMNS + """
                , d.biz_id, d.title, d.kind, g.id as goal_id, g.code as goal_code, g.name as goal_name,
                  case when d.kind = 'XLSX' then v.slides
                       else (select count(*) from deck_slide s where s.version_id = v.id and s.image is not null)::int end as drawn
                from deck d join biz b on b.id = d.biz_id
                join lateral (select * from deck_version x where x.deck_id = d.id order by x.version desc limit 1) v on true
                join app_user u on u.id = v.uploaded_by
                left join item g on g.id = d.goal_id and g.deleted_at is null
                where b.project_id = ? and d.deleted_at is null
                order by v.uploaded_at desc, d.id desc""").param(projectId)
                .query((rs, n) -> new SummaryRow(rs.getLong("deck_id"), rs.getLong("biz_id"), rs.getString("title"), rs.getString("kind"),
                        rs.getObject("goal_id") == null ? null : new GoalRow(rs.getLong("goal_id"), rs.getString("goal_code"), rs.getString("goal_name")),
                        version(rs),
                        rs.getInt("drawn")))
                .list();
    }

    long insertDeck(long bizId, String title, String kind, Long goalId, long userId, Instant now) {
        return jdbc.sql("insert into deck (biz_id, title, kind, goal_id, created_by, created_at) values (?, ?, ?, ?, ?, ?) returning id")
                .param(bizId).param(title).param(kind).param(goalId).param(userId).param(utc(now)).query(Long.class).single();
    }

    /** The project's live RFP 요구사항 with this id. */
    Optional<GoalRow> goal(long projectId, long goalId) {
        return jdbc.sql("select id, code, name from item where id = ? and project_id = ? and item_type = 'GOAL' and deleted_at is null")
                .param(goalId).param(projectId).query((rs, n) -> new GoalRow(rs.getLong(1), rs.getString(2), rs.getString(3))).optional();
    }

    void setGoal(long deckId, Long goalId) {
        jdbc.sql("update deck set goal_id = ? where id = ?").param(goalId).param(deckId).update();
    }

    /** Serializes the uploads of one deck, so that two get different version numbers. */
    void lockDeck(long deckId) {
        jdbc.sql("select pg_advisory_xact_lock(hashtextextended(?, 0))").param("deck:" + deckId).query((rs, n) -> 1).list();
    }

    int nextVersion(long deckId) {
        return jdbc.sql("select coalesce(max(version), 0) + 1 from deck_version where deck_id = ?").param(deckId).query(Integer.class).single();
    }

    long insertVersion(long deckId, int version, String fileName, String sha256, long size, int width, int height, int slides, long userId,
            Instant now) {
        return jdbc.sql("""
                insert into deck_version (deck_id, version, file_name, sha256, size, width, height, slides, uploaded_by, uploaded_at)
                values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id""")
                .param(deckId).param(version).param(fileName).param(sha256).param(size).param(width).param(height).param(slides).param(userId)
                .param(utc(now)).query(Long.class).single();
    }

    void insertSlide(long versionId, int no, String title, String body, String notes, String boxes, boolean hidden) {
        jdbc.sql("insert into deck_slide (version_id, no, title, body, notes, boxes, hidden) values (?, ?, ?, ?, ?, ?::jsonb, ?)")
                .param(versionId).param(no).param(title).param(body).param(notes).param(boxes).param(hidden).update();
    }

    void insertSheet(long versionId, int no, String name, boolean hidden, int rows, int cols, boolean truncated, String grid) {
        jdbc.sql("insert into deck_sheet (version_id, no, name, hidden, rows, cols, truncated, grid) values (?, ?, ?, ?, ?, ?, ?, ?::jsonb)")
                .param(versionId).param(no).param(name).param(hidden).param(rows).param(cols).param(truncated).param(grid).update();
    }

    List<SheetRow> sheets(long versionId) {
        return jdbc.sql("select no, name, hidden, rows, cols, truncated from deck_sheet where version_id = ? order by no").param(versionId)
                .query((rs, n) -> new SheetRow(rs.getInt("no"), rs.getString("name"), rs.getBoolean("hidden"), rs.getInt("rows"), rs.getInt("cols"),
                        rs.getBoolean("truncated")))
                .list();
    }

    Optional<String> grid(long versionId, int no) {
        return jdbc.sql("select grid::text from deck_sheet where version_id = ? and no = ?").param(versionId).param(no).query(String.class).optional();
    }

    /** Oldest first. */
    List<VersionRow> versions(long deckId) {
        return jdbc.sql(VERSION_COLUMNS + " from deck_version v join app_user u on u.id = v.uploaded_by where v.deck_id = ? order by v.version")
                .param(deckId).query((rs, n) -> version(rs)).list();
    }

    Optional<VersionRow> version(long versionId) {
        return jdbc.sql(VERSION_COLUMNS + " from deck_version v join app_user u on u.id = v.uploaded_by where v.id = ?")
                .param(versionId).query((rs, n) -> version(rs)).optional();
    }

    List<SlideRow> slides(long versionId) {
        return jdbc.sql("select no, title, body, notes, boxes::text, hidden, image, thumb, failed from deck_slide where version_id = ? order by no")
                .param(versionId)
                .query((rs, n) -> new SlideRow(rs.getInt("no"), rs.getString("title"), rs.getString("body"), rs.getString("notes"),
                        rs.getString("boxes"), rs.getBoolean("hidden"), rs.getString("image"), rs.getString("thumb"), rs.getBoolean("failed")))
                .list();
    }

    /** The versions with slides still to draw, oldest first. */
    List<Long> undrawn() {
        return jdbc.sql("select distinct version_id from deck_slide where image is null and not failed order by version_id")
                .query(Long.class).list();
    }

    /** The blob's row, made fresh so the collector does not take it before a row refers to it. */
    void touchBlob(String sha256, long size, Instant now) {
        jdbc.sql("insert into blob_file (sha256, size, created_at) values (?, ?, ?) on conflict (sha256) do update set created_at = excluded.created_at")
                .param(sha256).param(size).param(utc(now)).update();
    }

    void drawn(long versionId, int no, String image, String thumb) {
        jdbc.sql("update deck_slide set image = ?, thumb = ?, failed = false where version_id = ? and no = ?")
                .param(image).param(thumb).param(versionId).param(no).update();
    }

    void failed(long versionId, int no) {
        jdbc.sql("update deck_slide set failed = true where version_id = ? and no = ? and image is null").param(versionId).param(no).update();
    }

    void delete(long deckId, Instant now) {
        jdbc.sql("update deck set deleted_at = ? where id = ? and deleted_at is null").param(utc(now)).param(deckId).update();
    }

    private static final String VERSION_COLUMNS = """
            select v.id, v.deck_id, v.version, v.file_name, v.sha256, v.size, v.width, v.height, v.slides, u.display_name, v.uploaded_at""";

    private static VersionRow version(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new VersionRow(rs.getLong("id"), rs.getLong("deck_id"), rs.getInt("version"), rs.getString("file_name"), rs.getString("sha256"),
                rs.getLong("size"), rs.getInt("width"), rs.getInt("height"), rs.getInt("slides"), rs.getString("display_name"),
                rs.getObject("uploaded_at", OffsetDateTime.class).toInstant());
    }

    private static OffsetDateTime utc(Instant t) {
        return t.atOffset(ZoneOffset.UTC);
    }
}
