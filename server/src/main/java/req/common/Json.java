package req.common;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

/** The application-wide Jackson 3 mapper, used by MVC and by the WebSocket protocol alike. */
@Configuration(proxyBeanMethods = false)
public class Json {

    @Bean
    JsonMapper jsonMapper() {
        return JsonMapper.builder()
                .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                .build();
    }
}
