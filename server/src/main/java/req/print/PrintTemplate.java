package req.print;

import java.time.Instant;

/**
 * How a project's documents print (문서로 보기): plain text only, which the page shows as text, never as HTML. The title
 * format, header and footer may name {@code {프로젝트}}, {@code {목록}}, {@code {업무}}, {@code {기준선}} and
 * {@code {날짜}}, which the page fills in. {@code logo}: a picture of the project, on the cover and the header; null for
 * none. {@code updatedAt}: null while the project prints with the defaults.
 */
public record PrintTemplate(String titleFormat, String company, String header, String footer, Logo logo, Instant updatedAt) {

    /** The logo's file, served by GET /api/attachments/{id}. */
    public record Logo(long id, String fileName) {}

    /** The title a project prints with until someone sets its own. */
    public static final String DEFAULT_TITLE = "{프로젝트} {목록} 정의서";

    static PrintTemplate defaults() {
        return new PrintTemplate(DEFAULT_TITLE, "", "", "", null, null);
    }
}
