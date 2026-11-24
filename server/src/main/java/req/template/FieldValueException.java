package req.template;

/** A raw value that cannot become a field value. {@code code} is stable (INVALID_NUMBER, UNKNOWN_USER, ...). */
public class FieldValueException extends RuntimeException {

    private final String code;

    public FieldValueException(String code, String message) {
        super(message);
        this.code = code;
    }

    public String code() {
        return code;
    }
}
