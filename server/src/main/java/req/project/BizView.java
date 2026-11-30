package req.project;

/** {@code parentId}: the 업무 it sits under, null at the top. */
public record BizView(long id, long projectId, String code, String name, boolean active, String sortKey, Long parentId) {}
