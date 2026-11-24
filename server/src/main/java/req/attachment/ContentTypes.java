package req.attachment;

import java.util.Locale;
import java.util.Map;

/**
 * The content type an attachment is stored and served with, from its file name's extension alone: the type a client
 * declares is ignored. Only raster images and PDF get their own type (and are shown inline); everything else, SVG
 * included (it can carry script), is {@value #DOWNLOAD} and always downloads.
 */
public final class ContentTypes {

    public static final String DOWNLOAD = "application/octet-stream";
    public static final String PDF = "application/pdf";

    private static final Map<String, String> BY_EXTENSION = Map.of(
            "png", "image/png", "jpg", "image/jpeg", "jpeg", "image/jpeg", "gif", "image/gif", "webp", "image/webp",
            "bmp", "image/bmp", "pdf", PDF);

    private ContentTypes() {}

    public static String of(String fileName) {
        if (fileName == null) return DOWNLOAD;
        int dot = fileName.lastIndexOf('.');
        if (dot < 0) return DOWNLOAD;
        return BY_EXTENSION.getOrDefault(fileName.substring(dot + 1).toLowerCase(Locale.ROOT), DOWNLOAD);
    }

    /** Shown in the browser (an image, the PDF viewer) rather than downloaded. */
    public static boolean inline(String contentType) {
        return contentType.startsWith("image/") || contentType.equals(PDF);
    }
}
