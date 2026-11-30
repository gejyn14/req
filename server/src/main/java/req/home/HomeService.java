package req.home;

import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.flow.Progress;
import req.flow.ProgressReader;
import req.home.Home.Group;
import req.home.Home.Key;
import req.home.Home.Mark;
import req.home.Home.Row;
import req.home.Home.Section;
import req.home.HomeRepository.Rows;
import req.inbox.Todo;
import req.inbox.TodoService;
import req.project.ProjectRepository;
import req.template.TemplateService;

/** Builds the 내 할 일 home: the sections of the user's role ({@link Home#LAYOUT}), each read as it is now. */
@Service
public class HomeService {

    /** Rows a section shows; its count says how many there are. */
    static final int ROWS = 10;
    /** MY_REQS rows one read sends: the home the first, {@link #myRequirements} each next. */
    static final int PAGE = 500;

    private final HomeRepository repo;
    private final ProgressReader progress;
    private final TodoService todos;
    private final Marks marks;
    private final Guide guide;
    private final TemplateService templates;
    private final ProjectRepository projects;

    public HomeService(HomeRepository repo, ProgressReader progress, TodoService todos, Marks marks, Guide guide, TemplateService templates,
            ProjectRepository projects) {
        this.repo = repo;
        this.progress = progress;
        this.todos = todos;
        this.marks = marks;
        this.guide = guide;
        this.templates = templates;
        this.projects = projects;
    }

    public Home home(UserPrincipal u, long projectId) {
        return home(u, projectId, null);
    }

    /**
     * One snapshot, so the counts of one section agree with another's. {@code biz}: the 업무 picked on the page (each with
     * those under it) for 분석할 요구사항 and the 요구사항 totals; null or empty for the user's own 업무 and the whole project.
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Home home(UserPrincipal u, long projectId, List<Long> biz) {
        List<Key> keys = Home.LAYOUT.get(u.role());
        Todo todo = keys.contains(Key.CONFIRM) || keys.contains(Key.RECHECK) ? todos.todo(u, projectId) : null;
        Set<Long> picked = biz == null || biz.isEmpty() ? null : projects.bizTree(projectId).withDescendants(biz);
        return new Home(u.role(), guide.shows(u.id()), keys.stream().map(k -> section(k, u, projectId, todo, picked)).toList());
    }

    private Section section(Key k, UserPrincipal u, long p, Todo todo, Set<Long> picked) {
        return switch (k) {
            case FEEDBACK -> new Section(k, repo.newFeedback(), List.of(), List.of(), List.of());
            case CONFIRM -> {
                List<Row> rows = todo.confirm().stream().map(c -> Row.of(c.item(), null, c.requestedBy(), c.requestedAt(), null, null)).toList();
                yield new Section(k, rows.size(), first(rows), List.of(), List.of());
            }
            case TO_ANSWER -> rows(k, repo.toAnswer(u.id(), p, ROWS));
            case REJECTED -> rows(k, repo.rejected(u.id(), p, ROWS));
            case MY_REQS -> groups(k, repo.myRequirements(u.id(), p), page(progressRows(u.id(), p), 0));
            case TO_ANALYZE -> rows(k, repo.submitted(picked != null ? picked : u.role() == Role.ADMIN && u.bizIds().isEmpty() ? null : u.bizIds(), p, ROWS));
            case REVISION -> rows(k, repo.revisions(u.id(), p, ROWS));
            case MY_REQUESTS -> rows(k, repo.openRequests(u.id(), p, ROWS));
            case RECHECK -> new Section(k, todo.recheck().stream().mapToInt(Todo.Recheck::count).sum(), List.of(), List.of(),
                    first(todo.recheck()));
            case MY_ITEMS -> {
                Rows owned = repo.owned(u.id(), p, ROWS);
                yield new Section(k, owned.count(), owned.rows(), ordered(repo.ownedTypes(u.id(), p)), List.of());
            }
            case UNDOCUMENTED -> {
                var required = templates.required(p);
                yield groups(k, repo.undocumentedTypes(u.id(), p, required), repo.undocumented(u.id(), p, required, ROWS));
            }
            case RECENT -> {
                Marks.Listed m = marks.listed(u, p);
                Stream<Row> pinned = m.pinned().stream().limit(ROWS).map(x -> Row.of(x.item(), x.status(), null, x.at(), null, Mark.PINNED));
                Stream<Row> recent = m.recent().stream().limit(ROWS).map(x -> Row.of(x.item(), x.status(), null, x.at(), null, null));
                yield new Section(k, m.pinned().size() + m.recent().size(), Stream.concat(pinned, recent).toList(), List.of(), List.of());
            }
            case REQ_TOTALS -> groups(k, repo.requirementTotals(p, picked), List.of());
        };
    }

    /** MY_REQS rows from {@code offset} on, {@value #PAGE} at most, in the order the home sends them. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<Row> myRequirements(UserPrincipal u, long projectId, int offset) {
        return page(progressRows(u.id(), projectId), offset);
    }

    private static List<Row> page(List<Row> rows, int offset) {
        return rows.subList(Math.min(Math.max(offset, 0), rows.size()), Math.min(Math.max(offset, 0) + PAGE, rows.size()));
    }

    /** Every live 현업 요구사항 of the user with its 진행, the newest change of it or of its BA 요구사항 first. */
    private List<Row> progressRows(long userId, long p) {
        List<Row> mine = repo.mine(userId, p);
        Map<Long, Progress> of = progress.of(mine.stream().map(r -> r.item().id()).toList());
        return mine.stream()
                .map(r -> {
                    Progress x = of.get(r.item().id());
                    return new Row(r.item(), r.status(), null, x.changedAt(), null, null, null, false, x);
                })
                .sorted(Comparator.comparing(Row::at).reversed().thenComparing(r -> -r.item().id()))
                .toList();
    }

    private static Section rows(Key k, Rows r) {
        return new Section(k, r.count(), r.rows(), List.of(), List.of());
    }

    private static Section groups(Key k, List<Group> groups, List<Row> rows) {
        List<Group> g = ordered(groups);
        return new Section(k, g.stream().mapToInt(Group::count).sum(), rows, g, List.of());
    }

    /** By type in the menu's order, then by status in the type's own order (a label it does not list last). */
    private static List<Group> ordered(List<Group> groups) {
        Comparator<Group> byStatus = Comparator.comparingInt(g -> {
            int at = g.status() == null ? -1 : g.type().defaultStatuses().indexOf(g.status());
            return at < 0 && g.status() != null ? Integer.MAX_VALUE : at;
        });
        return groups.stream().sorted(Comparator.comparing(Group::type).thenComparing(byStatus)
                .thenComparing(g -> g.status() == null ? "" : g.status())).toList();
    }

    private static <T> List<T> first(List<T> all) {
        return all.subList(0, Math.min(ROWS, all.size()));
    }
}
