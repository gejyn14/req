package req.auth;

import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** User names for every signed-in role: the grid's 담당자 cells, and later the @-mention picker. */
@RestController
public class UserLookupController {

    static final int SEARCH_LIMIT = 20;

    private final UserRepository users;

    public UserLookupController(UserRepository users) {
        this.users = users;
    }

    /**
     * Without {@code q}: every user, inactive ones too. With it: up to 20 active users matching login or name; with
     * {@code item} too, who wrote on the item first, then the people of its 업무 (the @ picker of a comment on it).
     */
    @GetMapping("/api/users")
    List<UserRepository.UserRef> users(@RequestParam(required = false) String q, @RequestParam(required = false) Long item) {
        if (q == null || q.isBlank()) return users.refs();
        return users.searchActive(q.trim(), item, SEARCH_LIMIT);
    }
}
