package req.doc;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.Deflater;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.util.DisconnectedClientHelper;
import req.attachment.BlobStore;
import req.common.ApiException;
import req.doc.DocRepository.Exported;
import req.meta.ItemType;
import req.template.TemplateRepository;

/**
 * The documents of a list as one zip, written as it is read: for each listed item with a stored copy, in the list's
 * order, {@code <코드> <이름>.md} (the markdown its writer's browser sent) and the pictures it links under
 * {@code images/} that are the item's own files. A picture whose file is gone is left out; the document still goes.
 */
@Service
public class DocExport {

    private static final Logger log = LoggerFactory.getLogger(DocExport.class);
    static final int CHUNK = 100;
    static final int MAX_ITEMS = 50_000;
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyyMMdd");
    /** A picture as web/src/richtext/markdown.ts links it: {@code ](images/<attachment id>.<ext>} then a space or ")". */
    private static final Pattern PICTURE = Pattern.compile("]\\((images/([1-9][0-9]{0,17})\\.[A-Za-z0-9]{1,8})(?=[ )])");

    /** What a request resolves to before any byte is written. */
    record Plan(long projectId, ItemType type, List<Long> ids, String fileName) {}

    private final DocRepository repo;
    private final TemplateRepository templates;
    private final BlobStore blobs;
    private final Clock clock;

    DocExport(DocRepository repo, TemplateRepository templates, BlobStore blobs, Clock clock) {
        this.repo = repo;
        this.templates = templates;
        this.blobs = blobs;
        this.clock = clock;
    }

    /** Throws the 400 or 404 a stream could no longer report. Any item type whose template has documents. */
    Plan plan(long projectId, ItemType type, List<Long> itemIds) {
        if (type == null) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TYPE", "목록 종류가 없습니다.");
        String project = repo.projectName(projectId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "프로젝트를 찾을 수 없습니다."));
        if (!templates.template(projectId, type, false).map(TemplateRepository.TemplateRow::document).orElse(false)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "NO_DOCUMENT", type.label() + "에는 문서가 없습니다.");
        }
        List<Long> ids = itemIds == null ? List.of() : itemIds.stream().filter(id -> id != null && id > 0).distinct().toList();
        if (ids.size() > MAX_ITEMS) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "BATCH_TOO_LARGE", "한 번에 " + MAX_ITEMS + "건까지 내보낼 수 있습니다.");
        }
        String file = fileSafe(project) + "_" + fileSafe(type.label()) + "_문서_" + LocalDate.now(clock.withZone(KST)).format(STAMP) + ".zip";
        return new Plan(projectId, type, ids, file);
    }

    /**
     * A failure after the first bytes cannot become an error response: it is logged and rethrown, so the download
     * fails rather than passing for a finished file. A client that went away is one INFO line.
     */
    void write(OutputStream out, Plan plan) throws IOException {
        int[] written = {0};
        try {
            stream(out, plan, written);
        } catch (IOException e) {
            if (DisconnectedClientHelper.isClientDisconnectedException(e)) {
                log.info("document export cancelled by the client: project={} type={} documents written={} of {}", plan.projectId(), plan.type(),
                        written[0], plan.ids().size());
            } else {
                log.warn("document export aborted: project={} type={} documents written={} of {}: {}", plan.projectId(), plan.type(), written[0],
                        plan.ids().size(), e.toString());
            }
            throw e;
        } catch (RuntimeException | Error e) {
            log.error("document export failed: project={} type={} documents written={} of {}", plan.projectId(), plan.type(), written[0],
                    plan.ids().size(), e);
            throw e;
        }
    }

    private void stream(OutputStream out, Plan plan, int[] written) throws IOException {
        ZipOutputStream zip = new ZipOutputStream(out, StandardCharsets.UTF_8);
        Set<String> names = new HashSet<>();
        for (int from = 0; from < plan.ids().size(); from += CHUNK) {
            List<Long> ids = plan.ids().subList(from, Math.min(from + CHUNK, plan.ids().size()));
            Map<Long, Exported> docs = repo.exported(plan.projectId(), plan.type(), ids);
            for (long id : ids) {
                Exported d = docs.get(id);
                if (d == null) continue; // another project or type, deleted, or never written
                zip.setLevel(Deflater.DEFAULT_COMPRESSION);
                zip.putNextEntry(new ZipEntry(unique(names, fileSafe(d.code() + " " + (d.name() == null ? "" : d.name())))));
                zip.write(d.markdown().getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
                pictures(zip, d, names);
                written[0]++;
            }
            zip.flush();
        }
        zip.finish();
        out.flush();
    }

    /** The pictures the markdown links that are the item's own files, each once in the whole zip. */
    private void pictures(ZipOutputStream zip, Exported d, Set<String> names) throws IOException {
        Map<String, Long> linked = new LinkedHashMap<>();
        Matcher m = PICTURE.matcher(d.markdown());
        while (m.find()) linked.putIfAbsent(m.group(1), Long.parseLong(m.group(2)));
        if (linked.isEmpty()) return;
        Map<Long, String> own = repo.pictures(d.itemId(), new LinkedHashSet<>(linked.values()));
        zip.setLevel(Deflater.NO_COMPRESSION); // pictures are compressed already
        for (var e : linked.entrySet()) {
            String sha = own.get(e.getValue());
            if (sha == null || names.contains(e.getKey())) continue;
            InputStream in;
            try {
                in = Files.newInputStream(blobs.path(sha));
            } catch (NoSuchFileException gone) {
                log.warn("document export: the file of attachment {} ({}) of item {} is missing", e.getValue(), sha, d.itemId());
                continue;
            }
            try (in) {
                zip.putNextEntry(new ZipEntry(e.getKey()));
                in.transferTo(zip);
                zip.closeEntry();
            }
            names.add(e.getKey());
        }
    }

    /** {@code base}.md, or {@code base (2)}.md and on when two items' names come out the same. */
    private static String unique(Set<String> names, String base) {
        String name = base + ".md";
        for (int n = 2; names.contains(name); n++) name = base + " (" + n + ").md";
        names.add(name);
        return name;
    }

    private static final String ILLEGAL_FILE_CHARS = "[\\\\/:*?\"<>|\\p{Cntrl}]";

    /** A name every file system takes, as web/src/doc/exportDocument.ts makes it for one document. */
    static String fileSafe(String s) {
        String r = s.replaceAll(ILLEGAL_FILE_CHARS, "").strip();
        if (r.length() > 120) r = r.substring(0, 120).strip();
        return r.isEmpty() ? "문서" : r;
    }
}
