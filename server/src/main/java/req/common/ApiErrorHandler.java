package req.common;

import java.util.LinkedHashMap;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.validation.FieldError;
import org.springframework.web.ErrorResponse;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.util.unit.DataSize;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.MultipartException;

/** Renders every failure as {@code {"code","message"}} (plus extras). */
@RestControllerAdvice
public class ApiErrorHandler {

    private static final Logger log = LoggerFactory.getLogger(ApiErrorHandler.class);

    /** The upload limit (req.attachments.max-size), which the multipart limits follow. */
    private final DataSize maxUpload;

    public ApiErrorHandler(@Value("${req.attachments.max-size:200MB}") DataSize maxUpload) {
        this.maxUpload = maxUpload;
    }

    /** 413 FILE_TOO_LARGE naming the limit, e.g. "파일이 너무 큽니다. 200MB까지 올릴 수 있습니다."; {@code maxSize} carries it in bytes. */
    public static ApiException fileTooLarge(DataSize max) {
        return new ApiException(HttpStatus.CONTENT_TOO_LARGE, "FILE_TOO_LARGE", "파일이 너무 큽니다. " + sizeText(max.toBytes()) + "까지 올릴 수 있습니다.",
                Map.of("maxSize", max.toBytes()));
    }

    /** 200MB, 1KB, 1536B: the largest whole unit. */
    static String sizeText(long bytes) {
        String[] units = {"GB", "MB", "KB"};
        long[] sizes = {1L << 30, 1L << 20, 1L << 10};
        for (int i = 0; i < units.length; i++) if (bytes >= sizes[i] && bytes % sizes[i] == 0) return bytes / sizes[i] + units[i];
        return bytes + "B";
    }

    public static Map<String, Object> body(String code, String message, Map<String, Object> extra) {
        var body = new LinkedHashMap<String, Object>();
        body.put("code", code);
        body.put("message", message);
        body.putAll(extra);
        return body;
    }

    private static ResponseEntity<Map<String, Object>> json(HttpStatus status, Map<String, Object> body) {
        return ResponseEntity.status(status).contentType(MediaType.APPLICATION_JSON).body(body);
    }

    @ExceptionHandler(ApiException.class)
    ResponseEntity<Map<String, Object>> api(ApiException e) {
        return json(e.status(), body(e.code(), e.getMessage(), e.extra()));
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    ResponseEntity<Map<String, Object>> invalid(MethodArgumentNotValidException e) {
        FieldError first = e.getBindingResult().getFieldErrors().stream().findFirst().orElse(null);
        String message = first == null ? "요청 값이 올바르지 않습니다." : first.getDefaultMessage();
        return json(HttpStatus.BAD_REQUEST, body("INVALID_REQUEST", message, Map.of()));
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    ResponseEntity<Map<String, Object>> unreadable(HttpMessageNotReadableException e) {
        log.warn("Unreadable request body: {}", e.getMessage());
        return json(HttpStatus.BAD_REQUEST, body("INVALID_REQUEST", "요청 형식이 올바르지 않습니다. 새로 고쳐 보세요.", Map.of()));
    }

    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    ResponseEntity<Map<String, Object>> mismatch(MethodArgumentTypeMismatchException e) {
        log.warn("Bad value for parameter '{}': {}", e.getName(), e.getValue());
        return json(HttpStatus.BAD_REQUEST, body("INVALID_REQUEST", "요청 형식이 올바르지 않습니다. 새로 고쳐 보세요.", Map.of()));
    }

    /** Over the multipart limits: Tomcat's size exceptions arrive wrapped in this one. */
    @ExceptionHandler(MaxUploadSizeExceededException.class)
    ResponseEntity<Map<String, Object>> tooLarge(MaxUploadSizeExceededException e) {
        return api(fileTooLarge(maxUpload));
    }

    /** A multipart body that could not be read (cut off, malformed). */
    @ExceptionHandler(MultipartException.class)
    ResponseEntity<Map<String, Object>> multipart(MultipartException e) {
        log.warn("Unreadable multipart request: {}", e.getMessage());
        return json(HttpStatus.BAD_REQUEST, body("INVALID_REQUEST", "파일을 받지 못했습니다. 다시 올려 주세요.", Map.of()));
    }

    @ExceptionHandler(Exception.class)
    ResponseEntity<Map<String, Object>> other(Exception e, jakarta.servlet.http.HttpServletResponse response) throws Exception {
        if (response.isCommitted()) {
            // a stream (the xlsx export) failed after its first bytes went out: no JSON can follow them, and whoever threw has
            // logged it. Pass it on so the container aborts the connection, rather than ending the body as if it were whole.
            throw e;
        }
        if (e instanceof ErrorResponse er) {
            HttpStatus status = HttpStatus.resolve(er.getStatusCode().value());
            String code = status == null ? "ERROR" : status.name();
            String message = status == HttpStatus.NOT_FOUND ? "찾을 수 없습니다." : "요청을 처리할 수 없습니다. 새로 고쳐 보세요.";
            return json(status == null ? HttpStatus.INTERNAL_SERVER_ERROR : status, body(code, message, Map.of()));
        }
        log.error("Unhandled error", e);
        return json(HttpStatus.INTERNAL_SERVER_ERROR, body("INTERNAL", "서버 오류가 났습니다. 잠시 뒤 다시 해 보세요.", Map.of()));
    }
}
