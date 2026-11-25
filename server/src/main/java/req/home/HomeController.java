package req.home;

import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;

/** The signed-in user's 내 할 일, 최근 본 항목 and 고정. Every call reads or marks only the caller's own. */
@RestController
public class HomeController {

    private final HomeService home;
    private final Marks marks;

    public HomeController(HomeService home, Marks marks) {
        this.home = home;
        this.marks = marks;
    }

    @GetMapping("/api/projects/{p}/home")
    Home home(UserPrincipal u, @PathVariable long p) {
        return home.home(u, p);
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
