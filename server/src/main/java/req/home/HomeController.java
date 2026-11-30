package req.home;

import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;

/** The signed-in user's 내 할 일 and its first-login guide, 최근 본 항목 and 고정. Every call reads or marks only the caller's own. */
@RestController
public class HomeController {

    private final HomeService home;
    private final Marks marks;
    private final Guide guide;

    public HomeController(HomeService home, Marks marks, Guide guide) {
        this.home = home;
        this.marks = marks;
        this.guide = guide;
    }

    @PutMapping("/api/me/guide/dismissed")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void closeGuide(UserPrincipal u) {
        guide.close(u, true);
    }

    /** 안내 다시 보기 in 도움말. */
    @DeleteMapping("/api/me/guide/dismissed")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void showGuide(UserPrincipal u) {
        guide.close(u, false);
    }

    /** {@code biz}: the 업무 picked on the page, each with those under it; absent for the user's own and the whole project. */
    @GetMapping("/api/projects/{p}/home")
    Home home(UserPrincipal u, @PathVariable long p, @RequestParam(required = false) List<Long> biz) {
        return home.home(u, p, biz);
    }

    /** The next MY_REQS rows past the home's first page. */
    @GetMapping("/api/projects/{p}/home/my-reqs")
    Map<String, List<Home.Row>> myRequirements(UserPrincipal u, @PathVariable long p, @RequestParam(defaultValue = "0") int offset) {
        return Map.of("rows", home.myRequirements(u, p, offset));
    }

    @GetMapping("/api/projects/{p}/marks")
    Marks.Listed marks(UserPrincipal u, @PathVariable long p) {
        return marks.listed(u, p);
    }

    /** The item's detail opened. */
    @PostMapping("/api/items/{id}/seen")
    Marks.Seen seen(UserPrincipal u, @PathVariable long id) {
        return marks.seen(u, id);
    }

    @GetMapping("/api/items/{id}/pin")
    Marks.Seen pinned(UserPrincipal u, @PathVariable long id) {
        return marks.pinned(u, id);
    }

    @PutMapping("/api/items/{id}/pin")
    Marks.Seen pin(UserPrincipal u, @PathVariable long id) {
        return marks.pin(u, id, true);
    }

    @DeleteMapping("/api/items/{id}/pin")
    Marks.Seen unpin(UserPrincipal u, @PathVariable long id) {
        return marks.pin(u, id, false);
    }
}
