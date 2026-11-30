package req.project;

import java.util.List;
import java.util.Set;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import req.auth.BizAssigner;
import req.auth.UserDirectory;
import req.common.ApiException;
import req.common.Josa;
import req.meta.ItemType;

@Service
public class ProjectService implements BizAssigner {

    private final ProjectRepository repo;
    private final UserDirectory directory;
    private final ApplicationEventPublisher events;

    public ProjectService(ProjectRepository repo, UserDirectory directory,
            ApplicationEventPublisher events) {
        this.repo = repo;
        this.directory = directory;
        this.events = events;
    }

    public List<ProjectView> projects() {
        return repo.projects();
    }

    @Transactional
    public long createProject(String code, String name, Long copyTemplatesFrom) {
        String c = requireText(code, "코드");
        String n = requireText(name, "이름");
        if (copyTemplatesFrom != null && !repo.exists(copyTemplatesFrom)) throw notFound("프로젝트를 찾을 수 없습니다.");
        long id;
        try {
            id = repo.insertProject(c, n);
        } catch (DuplicateKeyException e) {
            throw duplicate("이미 있는 프로젝트 코드입니다.");
        }
        events.publishEvent(new ProjectCreatedEvent(id, copyTemplatesFrom));
        return id;
    }

    public List<BizView> biz(long projectId) {
        requireProject(projectId);
        return repo.biz(projectId);
    }

    public BizView createBiz(long projectId, String code, String name) {
        return createBiz(projectId, code, name, null);
    }

    /** {@code member}: an account given the new 업무 in the same transaction (the BA who makes it), or null for none. */
    @Transactional
    public BizView createBiz(long projectId, String code, String name, Long member) {
        requireProject(projectId);
        long id;
        try {
            id = repo.insertBiz(projectId, requireText(code, "업무 코드"), requireText(name, "업무 이름"));
        } catch (DuplicateKeyException e) {
            throw duplicate("이미 있는 업무 코드입니다.");
        }
        if (member != null) {
            repo.addUserBiz(member, id);
            events.publishEvent(new BizAssigned(member));
            directory.invalidate(member);
        }
        return repo.bizById(projectId, id).orElseThrow();
    }

    public BizView updateBiz(long projectId, long id, String name, Boolean active) {
        BizView b = repo.bizById(projectId, id).orElseThrow(() -> notFound("업무를 찾을 수 없습니다."));
        repo.updateBiz(id, name == null ? b.name() : requireText(name, "업무 이름"), active == null ? b.active() : active);
        return repo.bizById(projectId, id).orElseThrow();
    }

    public List<SystemView> systems(long projectId) {
        requireProject(projectId);
        return repo.systems(projectId);
    }

    public SystemView createSystem(long projectId, String name) {
        requireProject(projectId);
        try {
            return repo.systemById(projectId, repo.insertSystem(projectId, requireText(name, "현행 시스템 이름"))).orElseThrow();
        } catch (DuplicateKeyException e) {
            throw duplicate("이미 있는 현행 시스템입니다.");
        }
    }

    public SystemView renameSystem(long projectId, long id, String name) {
        repo.systemById(projectId, id).orElseThrow(() -> notFound("현행 시스템을 찾을 수 없습니다."));
        try {
            repo.renameSystem(id, requireText(name, "현행 시스템 이름"));
        } catch (DuplicateKeyException e) {
            throw duplicate("이미 있는 현행 시스템입니다.");
        }
        return repo.systemById(projectId, id).orElseThrow();
    }

    @Override
    @Transactional
    public void assignBiz(long userId, Set<Long> bizIds) {
        if (!repo.userExists(userId)) throw notFound("사용자를 찾을 수 없습니다.");
        if (repo.countBiz(bizIds) != bizIds.size()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "UNKNOWN_BIZ", "알 수 없는 업무가 있습니다.");
        }
        repo.replaceUserBiz(userId, bizIds);
        events.publishEvent(new BizAssigned(userId));
        directory.invalidate(userId);
    }

    public java.util.Map<Long, List<Long>> userBiz(long projectId) {
        requireProject(projectId);
        return repo.userBizByProject(projectId);
    }

    /** The lists a project's flow needs: never hidden. */
    private static final Set<ItemType> ALWAYS_SHOWN = Set.of(ItemType.BIZ_REQ, ItemType.BA_REQ);

    /**
     * Leaves `types` out of the project's menu. Only lists of their own can go (a 하위 목록 opens inside its 상위 문서),
     * and not 현업 or BA 요구사항, which the flow runs on. Sorted, so the setting reads the same however it was sent.
     */
    public List<String> hideTypes(long projectId, List<String> types) {
        requireProject(projectId);
        java.util.TreeSet<String> hidden = new java.util.TreeSet<>();
        for (String code : types) {
            ItemType t = java.util.Arrays.stream(ItemType.values()).filter(v -> v.name().equals(code)).findFirst()
                    .orElseThrow(() -> new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "없는 목록입니다: " + code));
            if (t.kind() == ItemType.Kind.CHILD || ALWAYS_SHOWN.contains(t)) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", Josa.subject(t.label()) + " 숨길 수 없는 목록입니다.");
            }
            hidden.add(t.name());
        }
        List<String> out = List.copyOf(hidden);
        repo.setHiddenTypes(projectId, out);
        return out;
    }

    /** The most days {@link #setRemindDays} takes. */
    public static final int MAX_REMIND_DAYS = 90;

    /** 다시 알림: after how many days a waiting 확인요청 or 영향확인 is told again; 0 turns it off. 400 outside 0 to 90. */
    public int setRemindDays(long projectId, int days) {
        requireProject(projectId);
        if (days < 0 || days > MAX_REMIND_DAYS) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "다시 알림 일수는 0일에서 " + MAX_REMIND_DAYS + "일까지 정할 수 있습니다.");
        }
        repo.setRemindDays(projectId, days);
        return days;
    }

    private void requireProject(long projectId) {
        if (!repo.exists(projectId)) throw notFound("프로젝트를 찾을 수 없습니다.");
    }

    private static String requireText(String v, String what) {
        if (v == null || v.isBlank()) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", Josa.object(what) + " 입력하세요.");
        return v.trim();
    }

    private static ApiException notFound(String message) {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
    }

    private static ApiException duplicate(String message) {
        return new ApiException(HttpStatus.CONFLICT, "DUPLICATE_CODE", message);
    }
}
