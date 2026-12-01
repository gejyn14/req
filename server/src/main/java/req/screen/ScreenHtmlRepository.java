package req.screen;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
class ScreenHtmlRepository {

    /** One version, with the name of who uploaded it and its files' count and bytes. */
    record VersionRow(long id, int version, String token, String entry, String uploadedBy, Instant uploadedAt, int files, long size) {}

    record FileRow(String sha256, String contentType) {}

    record ScreenRow(long id, String type, boolean live) {}

    private final JdbcClient jdbc;

    ScreenHtmlRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    Optional<ScreenRow> item(long itemId) {
        return jdbc.sql("select id, item_type, deleted_at is null as live from item where id = ?").param(itemId)
                .query((rs, n) -> new ScreenRow(rs.getLong("id"), rs.getString("item_type"), rs.getBoolean("live"))).optional();
    }

    /** Serializes the uploads of one screen, so that two get different version numbers. */
    void lockScreen(long itemId) {
        jdbc.sql("select pg_advisory_xact_lock(hashtextextended(?, 0))").param("screen-html:" + itemId).query((rs, n) -> 1).list();
    }

    int nextVersion(long itemId) {
        return jdbc.sql("select coalesce(max(version), 0) + 1 from screen_html where item_id = ?").param(itemId).query(Integer.class).single();
    }

    long insertVersion(long itemId, int version, String token, String entry, long userId, Instant now) {
        return jdbc.sql("insert into screen_html (item_id, version, token, entry, uploaded_by, uploaded_at) values (?, ?, ?, ?, ?, ?) returning id")
                .param(itemId).param(version).param(token).param(entry).param(userId).param(utc(now)).query(Long.class).single();
    }

    /** The blob's row, made fresh so the collector does not take it before the file row refers to it. */
    void touchBlob(String sha256, long size, Instant now) {
        jdbc.sql("insert into blob_file (sha256, size, created_at) values (?, ?, ?) on conflict (sha256) do update set created_at = excluded.created_at")
                .param(sha256).param(size).param(utc(now)).update();
    }

    void insertFile(long htmlId, String path, String sha256, String contentType, long size) {
        jdbc.sql("insert into screen_html_file (html_id, path, sha256, content_type, size) values (?, ?, ?, ?, ?)")
                .param(htmlId).param(path).param(sha256).param(contentType).param(size).update();
    }

    /** Newest first. */
    List<VersionRow> versions(long itemId) {
        return jdbc.sql("""
                select h.id, h.version, h.token, h.entry, u.display_name, h.uploaded_at,
                       (select count(*) from screen_html_file f where f.html_id = h.id) as files,
                       (select coalesce(sum(f.size), 0) from screen_html_file f where f.html_id = h.id) as size
                from screen_html h join app_user u on u.id = h.uploaded_by
                where h.item_id = ? order by h.version desc""")
                .param(itemId)
                .query((rs, n) -> new VersionRow(rs.getLong("id"), rs.getInt("version"), rs.getString("token"), rs.getString("entry"),
                        rs.getString("display_name"), rs.getObject("uploaded_at", OffsetDateTime.class).toInstant(), rs.getInt("files"),
                        rs.getLong("size")))
                .list();
    }

    /** Every file of a version, in path order. */
    List<ScreenHtmlService.FileInfo> files(long htmlId) {
        return jdbc.sql("select path, content_type, size from screen_html_file where html_id = ? order by path").param(htmlId)
                .query((rs, n) -> new ScreenHtmlService.FileInfo(rs.getString("path"), rs.getString("content_type"), rs.getLong("size"))).list();
    }

    /** The HTML pages of a version, in path order. */
    List<String> pages(long htmlId) {
        return jdbc.sql("select path from screen_html_file where html_id = ? and content_type = 'text/html' order by path")
                .param(htmlId).query(String.class).list();
    }

    /** A file of the version the token names, if the screen is not deleted. */
    Optional<FileRow> file(String token, String path) {
        return jdbc.sql("""
                select f.sha256, f.content_type from screen_html h
                join screen_html_file f on f.html_id = h.id
                join item i on i.id = h.item_id
                where h.token = ? and f.path = ? and i.deleted_at is null""")
                .param(token).param(path)
                .query((rs, n) -> new FileRow(rs.getString("sha256"), rs.getString("content_type"))).optional();
    }

    Optional<String> entry(String token) {
        return jdbc.sql("select entry from screen_html where token = ?").param(token).query(String.class).optional();
    }

    private static OffsetDateTime utc(Instant t) {
        return t.atOffset(ZoneOffset.UTC);
    }
}
