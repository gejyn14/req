package req.auth;

import java.util.Arrays;
import java.util.EnumSet;
import java.util.Set;

/**
 * Each role's label, whether it writes on items, and its {@link Capability}s. What a writer may change of an item is
 * req.project.Permissions. A role that only reads items is never asked in a 확인요청.
 */
public enum Role {
    ADMIN("관리자", true, EnumSet.allOf(Capability.class)),
    PM("PM", false, EnumSet.of(Capability.USAGE, Capability.TAKE_BASELINE, Capability.ADD_BIZ, Capability.REGISTER_TEAM)),
    BA("BA", true, EnumSet.of(Capability.ADD_BIZ)),
    DEV("개발자", true, EnumSet.noneOf(Capability.class)),
    BUSINESS("현업", true, EnumSet.noneOf(Capability.class)),
    VIEWER("조회", false, EnumSet.noneOf(Capability.class));

    private final String label;
    private final boolean writes;
    private final Set<Capability> capabilities;

    Role(String label, boolean writes, Set<Capability> capabilities) {
        this.label = label;
        this.writes = writes;
        this.capabilities = capabilities;
    }

    public String label() {
        return label;
    }

    /** Writes on items. 조회 and PM only read them, so a 확인요청 never asks them. */
    public boolean writes() {
        return writes;
    }

    public boolean can(Capability c) {
        return capabilities.contains(c);
    }

    public Set<Capability> capabilities() {
        return capabilities;
    }

    /**
     * Holds a power beyond {@link Capability#ADD_BIZ}, which a BA holds too: opens /api/admin (its 업무 pages are open to
     * ADD_BIZ as well), and its account is a staff one ({@link Capability#STAFF_ACCOUNTS}).
     */
    public boolean staff() {
        return capabilities.stream().anyMatch(c -> c != Capability.ADD_BIZ);
    }

    /** The names of the roles that only read items, for SQL ({@code role <> all(?)}). */
    public static String[] readers() {
        return Arrays.stream(values()).filter(r -> !r.writes).map(Enum::name).toArray(String[]::new);
    }

    /** DEV's label before F49: user sheets written then still say it. */
    static final String DEV_FORMER_LABEL = "설계/개발";

    /** Accepts the Korean label, DEV's former label, or the enum name (case-insensitive); null when none matches. */
    public static Role parse(String text) {
        if (text == null) return null;
        String t = text.trim();
        if (t.equals(DEV_FORMER_LABEL)) return DEV;
        for (Role r : values()) {
            if (r.label.equals(t) || r.name().equalsIgnoreCase(t)) return r;
        }
        return null;
    }
}
