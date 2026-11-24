package req.auth;

import java.security.SecureRandom;

/** Random temporary passwords: 12 characters, no look-alikes, at least one letter and one digit. */
public final class TempPasswords {

    private static final String LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    private static final String DIGITS = "23456789";
    private static final String ALL = LETTERS + DIGITS;
    private static final SecureRandom RANDOM = new SecureRandom();

    private TempPasswords() {}

    public static String generate() {
        return generate(12);
    }

    public static String generate(int length) {
        char[] out = new char[length];
        for (int i = 0; i < length; i++) out[i] = ALL.charAt(RANDOM.nextInt(ALL.length()));
        // Guarantee one letter and one digit at two different random positions.
        int letterAt = RANDOM.nextInt(length);
        int digitAt = (letterAt + 1 + RANDOM.nextInt(length - 1)) % length;
        out[letterAt] = LETTERS.charAt(RANDOM.nextInt(LETTERS.length()));
        out[digitAt] = DIGITS.charAt(RANDOM.nextInt(DIGITS.length()));
        return new String(out);
    }
}
