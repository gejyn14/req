package req.common;

import java.util.LinkedHashMap;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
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
import org.springframework.web.multipart.MaxUploadSizeExceededException;

/** Renders every failure as {@code {"code","message"}} (plus extras). */
@RestControllerAdvice
public class ApiErrorHandler {

    private static final Logger log = LoggerFactory.getLogger(ApiErrorHandler.class);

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
        return json(HttpStatus.BAD_REQUEST, body("INVALID_REQUEST", "요청 형식이 올바르지 않습니다.", Map.of()));
    }

    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    ResponseEntity<Map<String, Object>> mismatch(MethodArgumentTypeMismatchException e) {
        log.warn("Bad value for parameter '{}': {}", e.getName(), e.getValue());
        return json(HttpStatus.BAD_REQUEST, body("INVALID_REQUEST", "요청 형식이 올바르지 않습니다.", Map.of()));
    }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    ResponseEntity<Map<String, Object>> tooLarge(MaxUploadSizeExceededException e) {
        return json(HttpStatus.CONTENT_TOO_LARGE, body("FILE_TOO_LARGE", "파일이 너무 큽니다.", Map.of()));
    }

    @ExceptionHandler(Exception.class)
    ResponseEntity<Map<String, Object>> other(Exception e) {
        if (e instanceof ErrorResponse er) {
            HttpStatus status = HttpStatus.resolve(er.getStatusCode().value());
            String code = status == null ? "ERROR" : status.name();
            String message = status == HttpStatus.NOT_FOUND ? "찾을 수 없습니다." : "요청을 처리할 수 없습니다.";
            return json(status == null ? HttpStatus.INTERNAL_SERVER_ERROR : status, body(code, message, Map.of()));
        }
        log.error("Unhandled error", e);
        return json(HttpStatus.INTERNAL_SERVER_ERROR, body("INTERNAL", "서버 오류가 발생했습니다.", Map.of()));
    }
}
