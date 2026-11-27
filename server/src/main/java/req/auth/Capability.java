package req.auth;

/** A power outside the items, held by the roles {@link Role} names. The items' rules are req.project.Permissions. */
public enum Capability {
    /** 사용 현황. */
    USAGE,
    /** 의견 목록, 처리. */
    FEEDBACK,
    /** 기준선 만들기. */
    TAKE_BASELINE,
    /** 기준선 삭제. */
    DELETE_BASELINE,
    /**
     * 새 팀 등록: 업무 만들기와 이름 바꾸기; the accounts that are not staff ({@link Role#staff()}): adding them, their role,
     * 사용, 임시 비밀번호 and 업무; each 업무's template settings and copying them.
     */
    REGISTER_TEAM,
    /** The staff accounts: adding one, a role change to or from staff, its 사용, 임시 비밀번호 and 업무. */
    STAFF_ACCOUNTS,
    /** 프로젝트 만들기, 현행 시스템, 업무 사용 여부, the project-wide fields, their order and the statuses, 기준선 단계. */
    PROJECT_SETTINGS
}
