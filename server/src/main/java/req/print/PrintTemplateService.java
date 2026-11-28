package req.print;

import java.time.Clock;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;
import req.attachment.AttachmentService;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.common.Josa;
import req.project.ProjectRepository;

/**
 * A project's print template: every signed-in user reads it (each may print a document); the caller checks the right to
 * change it. Each field is kept as one plain line, without control or format characters.
 */
@Service
public class PrintTemplateService {

    /** The most characters a field keeps. */
    static final int MAX_LENGTH = 200;

    private final PrintTemplateRepository repo;
    private final ProjectRepository projects;
    private final AttachmentService attachments;
    private final Clock clock;

    PrintTemplateService(PrintTemplateRepository repo, ProjectRepository projects, AttachmentService attachments, Clock clock) {
        this.repo = repo;
        this.projects = projects;
        this.attachments = attachments;
        this.clock = clock;
    }

    /** The project's template, or the defaults while it has none. 404 for no such project. */
    public PrintTemplate get(long projectId) {
        requireProject(projectId);
        return repo.find(projectId).orElseGet(PrintTemplate::defaults);
    }

    /**
     * Every field at once. 400 when the title is blank, a field is too long, or the logo is not a picture of this project
     * (null: no logo).
     */
    public PrintTemplate save(UserPrincipal u, long projectId, String titleFormat, String company, String header, String footer, Long logoId) {
        requireProject(projectId);
        String title = limit(line(titleFormat), "문서 제목 형식");
        if (title.isEmpty()) throw invalid("BLANK_TITLE", "문서 제목 형식을 적으세요. 예: " + PrintTemplate.DEFAULT_TITLE);
        String c = limit(line(company), "회사·부서");
        String h = limit(line(header), "머리말");
        String f = limit(line(footer), "꼬리말");
        if (logoId != null && !repo.projectPicture(projectId, logoId)) {
            throw invalid("UNKNOWN_LOGO", "로고는 이 프로젝트의 인쇄 양식에 올린 그림이어야 합니다. 로고를 다시 올려 주세요.");
        }
        repo.save(projectId, title, c, h, f, logoId, u.id(), clock.instant());
        return get(projectId);
    }

    /** A new logo in place of the old one, the rest kept. 400 NOT_A_PICTURE for a file that is no picture. */
    public PrintTemplate uploadLogo(UserPrincipal u, long projectId, MultipartFile file) {
        PrintTemplate t = get(projectId);
        long logo = attachments.addToProject(u, projectId, file).id();
        return save(u, projectId, t.titleFormat(), t.company(), t.header(), t.footer(), logo);
    }

    /** One plain line: line breaks and tabs become spaces, control and format characters go, the ends are trimmed. */
    static String line(String s) {
        if (s == null) return "";
        return s.replaceAll("[\\r\\n\\t]+", " ").replaceAll("[\\p{Cc}\\p{Cf}]", "").strip();
    }

    private static String limit(String s, String label) {
        if (s.codePointCount(0, s.length()) > MAX_LENGTH) {
            throw invalid("TOO_LONG", Josa.topic(label) + " " + MAX_LENGTH + "자까지 쓸 수 있습니다. 줄여서 다시 적으세요.");
        }
        return s;
    }

    private void requireProject(long projectId) {
        if (!projects.exists(projectId)) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "프로젝트를 찾을 수 없습니다.");
    }

    private static ApiException invalid(String code, String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, code, message);
    }
}
