package req.common;

/**
 * The particle a word takes by how it is read: 은 or 는, 이 or 가, 과 or 와. A code such as REQ-H-0001 is read letter by
 * letter and digit by digit, so its last digit or letter decides (1 일 takes 은, 9 구 takes 는, L 엘 takes 은).
 */
public final class Josa {

    private Josa() {}

    /** The word with 은 or 는. */
    public static String topic(String word) {
        return word + (closed(word) ? "은" : "는");
    }

    /** The word with 이 or 가. */
    public static String subject(String word) {
        return word + (closed(word) ? "이" : "가");
    }

    /** Whether the word, read aloud, ends on a final consonant. */
    static boolean closed(String word) {
        if (word == null || word.isEmpty()) return false;
        char c = word.charAt(word.length() - 1);
        if (c >= 0xAC00 && c <= 0xD7A3) return (c - 0xAC00) % 28 != 0;
        if (c >= '0' && c <= '9') return "013678".indexOf(c) >= 0; // 영 일 삼 육 칠 팔
        return "LMNRlmnr".indexOf(c) >= 0; // 엘 엠 엔 알
    }
}
