package req.project;

public record BizView(long id, long projectId, String code, String name, boolean active, String sortKey) {}
