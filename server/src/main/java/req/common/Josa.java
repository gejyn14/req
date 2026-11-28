package req.common;

/**
 * The particle a word takes by how it is read: 은 or 는, 이 or 가, 을 or 를, 과 or 와, 으로 or 로. A code such as REQ-H-0001
 * is read letter by letter and digit by digit, so its last digit or letter decides (1 일 takes 은, 9 구 takes 는, L 엘
 * takes 은). A closing quote or bracket is skipped ('재제출'을). The web has the same rule in web/src/josa.ts.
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

    /** The word with 을 or 를. */
    public static String object(String word) {
        return word + (closed(word) ? "을" : "를");
    }

    /** The word with 과 or 와. */
    public static String with(String word) {
        return word + (closed(word) ? "과" : "와");
    }

    /** The word with 으로, or 로 after a vowel or ㄹ. */
    public static String toward(String word) {
        return word + (closed(word) && !endsOnL(word) ? "으로" : "로");
    }

    /** Whether the word, read aloud, ends on a final consonant. */
    static boolean closed(String word) {
        int c = last(word);
        if (c >= 0xAC00 && c <= 0xD7A3) return (c - 0xAC00) % 28 != 0;
        if (c >= '0' && c <= '9') return "013678".indexOf(c) >= 0; // 영 일 삼 육 칠 팔
        return c > 0 && "LMNRlmnr".indexOf(c) >= 0; // 엘 엠 엔 알
    }

    private static boolean endsOnL(String word) {
        int c = last(word);
        if (c >= 0xAC00 && c <= 0xD7A3) return (c - 0xAC00) % 28 == 8;
        return c > 0 && "178LRlr".indexOf(c) >= 0; // 일 칠 팔 엘 알
    }

    /** The last character that is read, past closing quotes and brackets; 0 for none. */
    private static int last(String word) {
        if (word == null) return 0;
        for (int i = word.length() - 1; i >= 0; i--) {
            char c = word.charAt(i);
            if ("'\"’”)]」』".indexOf(c) < 0) return c;
        }
        return 0;
    }
}
