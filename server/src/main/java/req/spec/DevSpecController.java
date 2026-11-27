package req.spec;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 개발 명세 over REST. Reading is open to everyone signed in, as every item read is. */
@RestController
public class DevSpecController {

    private final DevSpecService specs;

    public DevSpecController(DevSpecService specs) {
        this.specs = specs;
    }

    /** {@code baseline}: also what of the page changed since that 기준선. */
    @GetMapping("/api/items/{id}/spec")
    DevSpec spec(@PathVariable long id, @RequestParam(required = false) Long baseline) {
        return specs.spec(id, baseline);
    }
}
