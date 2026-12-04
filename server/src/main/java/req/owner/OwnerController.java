package req.owner;

import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;
import req.meta.ItemType;

/** 소속 over REST. Reading is open to everyone signed in, as every item read is; it is set with the batch (ownerItem, ownerPart). */
@RestController
public class OwnerController {

    private final OwnerService owners;
    private final BizHomeService bizHome;

    public OwnerController(OwnerService owners, BizHomeService bizHome) {
        this.owners = owners;
        this.bizHome = bizHome;
    }

    /** The 업무 홈 of {@code biz} (ids, those under them included); none for the whole project. */
    @GetMapping("/api/projects/{p}/biz-home")
    BizHome bizHome(@PathVariable long p, @RequestParam(required = false) List<Long> biz) {
        return bizHome.home(p, biz == null ? List.of() : biz);
    }

    /** The project's RFP 요구사항 with their counts, for the cards of the list. */
    @GetMapping("/api/projects/{p}/goals")
    List<GoalPage.Card> goals(@PathVariable long p) {
        return owners.goals(p);
    }

    /** An RFP 요구사항's home: its 명세, 요청, IT 요건, 업무 규칙 and 영향, and what waits on the reader. */
    @GetMapping("/api/projects/{p}/goals/{id}")
    GoalPage goal(UserPrincipal u, @PathVariable long p, @PathVariable long id) {
        return owners.goal(u, p, id);
    }

    /** The 명세 and 요청 under every 화면 ({@code type=SCREEN}) or 업무 규칙 ({@code type=RULE}), for their list. */
    @GetMapping("/api/projects/{p}/owners/requirements")
    OwnerService.Owned owned(@PathVariable long p, @RequestParam String type) {
        ItemType t;
        try {
            t = ItemType.valueOf(type);
        } catch (IllegalArgumentException e) {
            t = null;
        }
        return owners.owned(p, t);
    }

    /** A 화면 or 업무 규칙's page: its components, its 명세, the other 명세 that touch it, its 요청. */
    @GetMapping("/api/projects/{p}/owners/{id}")
    OwnerPage page(@PathVariable long p, @PathVariable long id) {
        return owners.page(p, id);
    }

    /** One requirement's 소속, alias, 구분 and the components it may be pinned to. */
    @GetMapping("/api/projects/{p}/items/{id}/belong")
    OwnerService.Belong belong(@PathVariable long p, @PathVariable long id) {
        return owners.belong(p, id);
    }

    /** The 명세 a 요청 was split into (REFINES), each with its own 소속. */
    @GetMapping("/api/projects/{p}/requests/{id}/specs")
    OwnerService.Split split(@PathVariable long p, @PathVariable long id) {
        return owners.split(p, id);
    }
}
