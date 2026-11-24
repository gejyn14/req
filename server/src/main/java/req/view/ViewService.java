package req.view;

import java.time.Clock;
import java.util.List;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.meta.ItemType;
import req.project.Permissions;
import req.view.ViewRepository.ViewRow;
import tools.jackson.databind.JsonNode;

/**
 * Saved grid views. Everyone reads the views of their project: their own personal ones and every 업무's shared ones.
 * Any signed-in user keeps personal views, which only they change; a shared 업무 view is created and changed by ADMIN and
 * the BA of that 업무.
 */
@Service
public class ViewService {

    /** The top-level keys of the web's ViewState. */
    static final Set<String> CONFIG_KEYS = Set.of("columns", "frozen", "sort", "filters", "groupBy", "rowLines");
    static final int MAX_CONFIG_BYTES = 64 * 1024;
    private static final int MAX_NAME = 100;

    private final ViewRepository repo;
    private final Permissions permissions;
    private final Clock clock;

    public ViewService(ViewRepository repo, Permissions permissions, Clock clock) {
        this.repo = repo;
        this.permissions = permissions;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public List<SavedView> list(UserPrincipal u, long projectId, ItemType type) {
        return repo.visible(projectId, type, u.id()).stream().map(r -> dto(u, r)).toList();
    }

    /** {@code bizId} null keeps the view for the caller alone; set, it is shared by that 업무. */
    @Transactional
    public SavedView create(UserPrincipal u, long projectId, ItemType type, String name, Long bizId, JsonNode config) {
        String n = requireName(name);
        requireConfig(config);
        if (!repo.projectExists(projectId)) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "프로젝트를 찾을 수 없습니다.");
        if (bizId != null) {
            permissions.requireBizManager(u, bizId);
            if (!repo.bizInProject(projectId, bizId)) throw new ApiException(HttpStatus.BAD_REQUEST, "UNKNOWN_BIZ", "알 수 없는 업무입니다.");
        }
        long id = repo.insert(projectId, type, n, bizId == null ? u.id() : null, bizId, config, u.id(), clock.instant());
        return dto(u, repo.find(id).orElseThrow());
    }

    /** Either part may be left out (null) to keep it. */
    @Transactional
    public SavedView update(UserPrincipal u, long id, String name, JsonNode config) {
        ViewRow r = requireEditable(u, id);
        String n = name == null ? r.name() : requireName(name);
        JsonNode c = config == null ? repo.parse(r.config()) : config;
        if (config != null) requireConfig(config);
        repo.update(id, n, c, clock.instant());
        return dto(u, repo.find(id).orElseThrow());
    }

    @Transactional
    public void delete(UserPrincipal u, long id) {
        requireEditable(u, id);
        repo.delete(id);
    }

    private ViewRow requireEditable(UserPrincipal u, long id) {
        ViewRow r = repo.find(id).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "보기를 찾을 수 없습니다."));
        if (!editable(u, r)) throw Permissions.forbidden();
        return r;
    }

    private boolean editable(UserPrincipal u, ViewRow r) {
        return r.ownerId() != null ? r.ownerId() == u.id() : permissions.canManageBiz(u, r.bizId());
    }

    private SavedView dto(UserPrincipal u, ViewRow r) {
        return new SavedView(r.id(), r.type(), r.name(), r.ownerId(), r.bizId(), repo.parse(r.config()), r.createdBy(), r.updatedAt(),
                editable(u, r));
    }

    private static String requireName(String name) {
        if (name == null || name.isBlank()) throw invalid("보기 이름을 입력하세요.");
        String n = name.trim();
        if (n.length() > MAX_NAME) throw invalid("보기 이름은 " + MAX_NAME + "자까지 입력할 수 있습니다.");
        return n;
    }

    /** A JSON object of at most 64KB whose keys are ViewState keys. */
    private void requireConfig(JsonNode config) {
        if (config == null || !config.isObject()) throw invalid("보기 설정이 올바르지 않습니다.");
        for (String k : config.propertyNames()) if (!CONFIG_KEYS.contains(k)) throw invalid("알 수 없는 보기 설정입니다: " + k);
        if (repo.size(config) > MAX_CONFIG_BYTES) throw invalid("보기 설정이 너무 큽니다.");
    }

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", message);
    }
}
