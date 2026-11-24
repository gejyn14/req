package req.view;

import java.time.Instant;
import tools.jackson.databind.JsonNode;

/**
 * A saved grid view of one item type: personal ({@code ownerId}) or shared by a 업무 ({@code bizId}), never both.
 * {@code config} is the web's ViewState. {@code editable} says whether the caller may change or delete it.
 */
public record SavedView(long id, String type, String name, Long ownerId, Long bizId, JsonNode config, long createdBy,
        Instant updatedAt, boolean editable) {}
