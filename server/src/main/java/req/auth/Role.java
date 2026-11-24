package req.auth;

public enum Role {
    ADMIN("관리자"), BA("BA"), DEV("설계/개발"), BUSINESS("현업"), VIEWER("조회");

    private final String label;

    Role(String label) {
        this.label = label;
    }

    public String label() {
        return label;
    }

    /** Accepts the Korean label or the enum name (case-insensitive); null when neither matches. */
    public static Role parse(String text) {
        if (text == null) return null;
        String t = text.trim();
        for (Role r : values()) {
            if (r.label.equals(t) || r.name().equalsIgnoreCase(t)) return r;
        }
        return null;
    }
}
