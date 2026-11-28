package req.meta;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.util.unit.DataSize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import req.auth.Role;
import req.config.WebConfig.BuildId;

/**
 * The vocabulary the SPA needs: item types (with {@code workflow}: status moves only through 흐름 actions; {@code signOff}:
 * the status only a BA of the item's 업무 or ADMIN moves it into or out of, or null; {@code done}: a 산출물's 작성완료, whose
 * moves need every 필수 칸 or a reason, or null; {@code body}: FIELDS, or DOCUMENT when
 * the co-edited document is the item's content), link types,
 * roles, field types, the build id, and the largest attachment in bytes ({@code maxAttachmentSize}, so a file over it is
 * refused before it is sent).
 */
@RestController
public class MetaController {

    private final BuildId buildId;
    private final DataSize maxAttachmentSize;

    public MetaController(BuildId buildId, @Value("${req.attachments.max-size:200MB}") DataSize maxAttachmentSize) {
        this.buildId = buildId;
        this.maxAttachmentSize = maxAttachmentSize;
    }

    @GetMapping("/api/meta")
    Map<String, Object> meta() {
        var out = new LinkedHashMap<String, Object>();
        out.put("itemTypes", java.util.Arrays.stream(ItemType.values()).map(MetaController::itemType).toList());
        out.put("linkTypes", java.util.Arrays.stream(LinkType.values()).map(MetaController::linkType).toList());
        out.put("roles", java.util.Arrays.stream(Role.values())
                .map(r -> Map.of("code", r.name(), "label", r.label())).toList());
        out.put("fieldTypes", java.util.Arrays.stream(FieldType.values()).map(Enum::name).toList());
        out.put("build", buildId.value());
        out.put("maxAttachmentSize", maxAttachmentSize.toBytes());
        return out;
    }

    private static Map<String, Object> itemType(ItemType t) {
        var m = new LinkedHashMap<String, Object>();
        m.put("code", t.name());
        m.put("label", t.label());
        m.put("autoPrefix", t.autoPrefix());
        m.put("parent", t.parent() == null ? null : t.parent().name());
        m.put("kind", t.kind().name());
        m.put("defaultStatuses", t.defaultStatuses());
        m.put("workflow", t.hasWorkflow());
        m.put("signOff", t.signOff());
        m.put("done", t.done());
        m.put("body", t.body().name());
        return m;
    }

    private static Map<String, Object> linkType(LinkType t) {
        var m = new LinkedHashMap<String, Object>();
        m.put("code", t.name());
        List<List<String>> pairs = t.allowedPairs().stream().map(p -> List.of(p.from().name(), p.to().name())).toList();
        m.put("pairs", pairs);
        m.put("forwardLabel", t.forwardLabel());
        m.put("reverseLabel", t.reverseLabel());
        m.put("lateral", t.lateral());
        m.put("maxIncomingPerTarget", t.maxIncomingPerTarget());
        m.put("attrKeys", t.attrKeys().stream().sorted().toList());
        return m;
    }
}
