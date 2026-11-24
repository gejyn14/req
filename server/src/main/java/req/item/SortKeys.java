package req.item;

/**
 * Fractional row-order keys: a port of rocicorp {@code fractional-indexing} {@code generateKeyBetween} with base-62
 * digits {@code 0-9A-Za-z}. A key is a variable-length integer part (its head letter gives the length: {@code a} is 2,
 * {@code b} 3, ... and {@code Z} 2, {@code Y} 3, ... for the negative side) followed by a fraction with no trailing zero.
 * Keys order by plain byte comparison, which is {@code collate "C"} in the database and {@link String#compareTo} here.
 */
public final class SortKeys {

    static final String DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    private static final char ZERO = DIGITS.charAt(0);
    private static final char LAST = DIGITS.charAt(DIGITS.length() - 1);
    private static final String SMALLEST_INTEGER = "A" + String.valueOf(ZERO).repeat(26);

    private SortKeys() {}

    /** A key strictly between {@code a} and {@code b}; null means the open end. Throws IllegalArgumentException when a >= b. */
    public static String between(String a, String b) {
        if (a != null) validateOrderKey(a);
        if (b != null) validateOrderKey(b);
        if (a != null && b != null && a.compareTo(b) >= 0) throw new IllegalArgumentException(a + " >= " + b);
        if (a == null) {
            if (b == null) return "a" + ZERO;
            String ib = integerPart(b);
            String fb = b.substring(ib.length());
            if (ib.equals(SMALLEST_INTEGER)) return ib + midpoint("", fb);
            if (ib.compareTo(b) < 0) return ib;
            String res = decrementInteger(ib);
            if (res == null) throw new IllegalArgumentException("cannot decrement any more");
            return res;
        }
        if (b == null) {
            String ia = integerPart(a);
            String fa = a.substring(ia.length());
            String i = incrementInteger(ia);
            return i == null ? ia + midpoint(fa, null) : i;
        }
        String ia = integerPart(a);
        String fa = a.substring(ia.length());
        String ib = integerPart(b);
        String fb = b.substring(ib.length());
        if (ia.equals(ib)) return ia + midpoint(fa, fb);
        String i = incrementInteger(ia);
        if (i == null) throw new IllegalArgumentException("cannot increment any more");
        if (i.compareTo(b) < 0) return i;
        return ia + midpoint(fa, null);
    }

    /** A fraction between two fractions ({@code b == null} is the open end); neither may end in the zero digit. */
    private static String midpoint(String a, String b) {
        if (b != null && a.compareTo(b) >= 0) throw new IllegalArgumentException(a + " >= " + b);
        if (endsWithZero(a) || (b != null && endsWithZero(b))) throw new IllegalArgumentException("trailing zero");
        if (b != null && !b.isEmpty()) {
            // Drop the common prefix, padding a with zeros (b cannot end before a while they share a prefix).
            int n = 0;
            while (n < b.length() && (n < a.length() ? a.charAt(n) : ZERO) == b.charAt(n)) n++;
            if (n > 0) return b.substring(0, n) + midpoint(n < a.length() ? a.substring(n) : "", b.substring(n));
        }
        int digitA = a.isEmpty() ? 0 : DIGITS.indexOf(a.charAt(0));
        int digitB = b == null ? DIGITS.length() : b.isEmpty() ? -1 : DIGITS.indexOf(b.charAt(0));
        if (digitB - digitA > 1) return String.valueOf(DIGITS.charAt((int) Math.round(0.5 * (digitA + digitB))));
        if (b != null && b.length() > 1) return b.substring(0, 1);
        // b is open or one digit right after a's first digit: keep a's digit and go one level deeper.
        return DIGITS.charAt(digitA) + midpoint(a.isEmpty() ? "" : a.substring(1), null);
    }

    private static boolean endsWithZero(String s) {
        return !s.isEmpty() && s.charAt(s.length() - 1) == ZERO;
    }

    private static int integerLength(char head) {
        if (head >= 'a' && head <= 'z') return head - 'a' + 2;
        if (head >= 'A' && head <= 'Z') return 'Z' - head + 2;
        throw new IllegalArgumentException("invalid order key head: " + head);
    }

    private static String integerPart(String key) {
        if (key.isEmpty()) throw new IllegalArgumentException("empty order key");
        int len = integerLength(key.charAt(0));
        if (len > key.length()) throw new IllegalArgumentException("invalid order key: " + key);
        return key.substring(0, len);
    }

    private static void validateOrderKey(String key) {
        if (key.equals(SMALLEST_INTEGER)) throw new IllegalArgumentException("invalid order key: " + key);
        String i = integerPart(key);
        for (int n = 1; n < key.length(); n++) {
            if (DIGITS.indexOf(key.charAt(n)) < 0) throw new IllegalArgumentException("invalid order key: " + key);
        }
        if (endsWithZero(key.substring(i.length()))) throw new IllegalArgumentException("invalid order key: " + key);
    }

    private static void validateInteger(String i) {
        if (i.length() != integerLength(i.charAt(0))) throw new IllegalArgumentException("invalid integer part: " + i);
    }

    /** The next integer part, or null past the largest ("z" followed by 26 last digits). */
    private static String incrementInteger(String x) {
        validateInteger(x);
        char head = x.charAt(0);
        StringBuilder digs = new StringBuilder(x.substring(1));
        boolean carry = true;
        for (int i = digs.length() - 1; carry && i >= 0; i--) {
            int d = DIGITS.indexOf(digs.charAt(i)) + 1;
            if (d == DIGITS.length()) {
                digs.setCharAt(i, ZERO);
            } else {
                digs.setCharAt(i, DIGITS.charAt(d));
                carry = false;
            }
        }
        if (!carry) return head + digs.toString();
        if (head == 'Z') return "a" + ZERO;
        if (head == 'z') return null;
        char h = (char) (head + 1);
        if (h > 'a') digs.append(ZERO);
        else digs.setLength(digs.length() - 1);
        return h + digs.toString();
    }

    /** The previous integer part, or null below the smallest ("A" followed by 26 zero digits). */
    private static String decrementInteger(String x) {
        validateInteger(x);
        char head = x.charAt(0);
        StringBuilder digs = new StringBuilder(x.substring(1));
        boolean borrow = true;
        for (int i = digs.length() - 1; borrow && i >= 0; i--) {
            int d = DIGITS.indexOf(digs.charAt(i)) - 1;
            if (d == -1) {
                digs.setCharAt(i, LAST);
            } else {
                digs.setCharAt(i, DIGITS.charAt(d));
                borrow = false;
            }
        }
        if (!borrow) return head + digs.toString();
        if (head == 'a') return "Z" + LAST;
        if (head == 'A') return null;
        char h = (char) (head - 1);
        if (h < 'Z') digs.append(LAST);
        else digs.setLength(digs.length() - 1);
        return h + digs.toString();
    }
}
