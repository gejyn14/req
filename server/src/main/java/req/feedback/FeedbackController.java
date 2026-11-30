package req.feedback;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.Clock;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.auth.Capability;
import req.auth.UserPrincipal;
import req.auth.UserRepository;
import req.common.ApiException;
import req.feedback.FeedbackView.Status;

/** 의견 보내기: anyone signed in sends; {@link Capability#FEEDBACK} lists them and marks them done. */
@RestController
public class FeedbackController {

    /**
     * {@code page} is the path and query the user was on. The admin list opens it as a link inside the app, so it has to
     * be such a path: one slash, never a scheme or another host. {@code purpose}: what the sender came in to do, optional.
     */
    public record Send(Long projectId,
            @Size(max = 2_000, message = "화면 주소가 너무 깁니다.")
            @Pattern(regexp = "/(?![/\\\\]).*", message = "화면 주소가 올바르지 않습니다.") String page,
            @Size(max = 100, message = "빌드 표시가 너무 깁니다.") String buildId,
            @NotBlank(message = "내용을 입력하세요.") @Size(max = 4_000, message = "의견은 4,000자까지 쓸 수 있습니다.") String body,
            @Size(max = 500, message = "무엇을 하러 들어오셨는지는 500자까지 쓸 수 있습니다.") String purpose) {}

    private final FeedbackRepository repo;
    private final UserRepository users;
    private final Clock clock;

    FeedbackController(FeedbackRepository repo, UserRepository users, Clock clock) {
        this.repo = repo;
        this.users = users;
        this.clock = clock;
    }

    @PostMapping("/api/feedback")
    Map<String, Object> send(UserPrincipal me, @Valid @RequestBody Send s) {
        String purpose = s.purpose() == null || s.purpose().isBlank() ? null : s.purpose().strip();
        return Map.of("id", repo.insert(me.id(), s.projectId(), s.page(), s.buildId(), s.body(), purpose, users.variant(me.id()), clock.instant()));
    }

    /** {@code variant} A or B: only the 의견 sent with those screens. */
    @GetMapping("/api/admin/feedback")
    List<FeedbackView> list(UserPrincipal me, @RequestParam(required = false) Status status, @RequestParam(required = false) String variant) {
        me.require(Capability.FEEDBACK);
        return repo.list(status, variant);
    }

    @PostMapping("/api/admin/feedback/{id}/done")
    FeedbackView done(UserPrincipal me, @PathVariable long id) {
        me.require(Capability.FEEDBACK);
        repo.markDone(id, me.id(), clock.instant());
        return repo.find(id).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "의견을 찾을 수 없습니다."));
    }
}
