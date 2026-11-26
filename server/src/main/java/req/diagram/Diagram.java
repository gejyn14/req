package req.diagram;

import req.meta.ItemType;

/**
 * One diagram over the 엔터티 list (논리 ERD) or the 테이블 list (물리 ERD). Without a name it is the 업무 view: every live
 * item of its type in its 업무. With one it is a 주제 영역 showing the items placed in it, from any 업무. Either way the 업무
 * says who may arrange it. {@code version} rises with every write of its nodes. {@code id} is null for a 업무 view nobody
 * has arranged yet: reading one stores nothing.
 */
public record Diagram(Long id, long projectId, ItemType type, Long bizId, String name, long version) {

    static Diagram unstored(long projectId, ItemType type, long bizId) {
        return new Diagram(null, projectId, type, bizId, null, 0);
    }

    public boolean bizView() {
        return name == null;
    }
}
