package req.attachment;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** Content types by extension, the Content-Disposition header and the stored file name. */
class AttachmentFormatTest {

    @Test
    void contentTypeByExtensionOnly() {
        assertThat(ContentTypes.of("a.png")).isEqualTo("image/png");
        assertThat(ContentTypes.of("사진.JPG")).isEqualTo("image/jpeg");
        assertThat(ContentTypes.of("b.jpeg")).isEqualTo("image/jpeg");
        assertThat(ContentTypes.of("c.gif")).isEqualTo("image/gif");
        assertThat(ContentTypes.of("d.webp")).isEqualTo("image/webp");
        assertThat(ContentTypes.of("e.bmp")).isEqualTo("image/bmp");
        assertThat(ContentTypes.of("화면 설명서.pdf")).isEqualTo("application/pdf");
        assertThat(ContentTypes.of("a.svg")).isEqualTo("application/octet-stream");
        assertThat(ContentTypes.of("x.html")).isEqualTo("application/octet-stream");
        assertThat(ContentTypes.of("보고서.xlsx")).isEqualTo("application/octet-stream");
        assertThat(ContentTypes.of("noextension")).isEqualTo("application/octet-stream");
        assertThat(ContentTypes.of("trailing.")).isEqualTo("application/octet-stream");
    }

    @Test
    void inlineOnlyForImagesAndPdf() {
        assertThat(ContentTypes.inline("image/png")).isTrue();
        assertThat(ContentTypes.inline("application/pdf")).isTrue();
        assertThat(ContentTypes.inline("application/octet-stream")).isFalse();
    }

    @Test
    void dispositionHasAnAsciiFallbackAndRfc5987Name() {
        assertThat(ContentDisposition.header("화면 설명서.pdf", true)).isEqualTo(
                "inline; filename=\"__ ___.pdf\"; filename*=UTF-8''%ED%99%94%EB%A9%B4%20%EC%84%A4%EB%AA%85%EC%84%9C.pdf");
        assertThat(ContentDisposition.header("a \"b\"\\c;.txt", false))
                .isEqualTo("attachment; filename=\"a _b__c;.txt\"; filename*=UTF-8''a%20%22b%22%5Cc%3B.txt");
        assertThat(ContentDisposition.header("report-v1_final.txt", false))
                .isEqualTo("attachment; filename=\"report-v1_final.txt\"; filename*=UTF-8''report-v1_final.txt");
    }

    @Test
    void fileNameDropsPathsAndControlsAndStaysWithin255() {
        assertThat(AttachmentService.cleanName("C:\\Users\\me\\Desktop\\보고서.xlsx")).isEqualTo("보고서.xlsx");
        assertThat(AttachmentService.cleanName("../../etc/passwd")).isEqualTo("passwd");
        assertThat(AttachmentService.cleanName("a\u0000b\r\n\tc\u202Efdp.exe")).isEqualTo("abcfdp.exe");
        assertThat(AttachmentService.cleanName("  ")).isEqualTo("파일");
        assertThat(AttachmentService.cleanName(null)).isEqualTo("파일");
        assertThat(AttachmentService.cleanName("..")).isEqualTo("파일");
        // macOS sends decomposed Hangul: stored composed, as Windows shows it
        assertThat(AttachmentService.cleanName("\u1112\u1161\u11AB.png")).isEqualTo("한.png");
        String longName = "가".repeat(300) + ".pdf";
        String clean = AttachmentService.cleanName(longName);
        assertThat(clean.codePointCount(0, clean.length())).isEqualTo(255);
        assertThat(clean).endsWith(".pdf").startsWith("가가");
    }
}
