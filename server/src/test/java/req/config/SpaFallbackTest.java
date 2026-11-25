package req.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Import;
import req.support.IntegrationTest;
import req.support.TestcontainersConfig;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "spring.datasource.hikari.maximum-pool-size=" + IntegrationTest.TEST_POOL)
@Import(TestcontainersConfig.class)
class SpaFallbackTest {

    @LocalServerPort int port;

    private HttpResponse<String> get(String path) throws Exception {
        return HttpClient.newHttpClient().send(
                HttpRequest.newBuilder(URI.create("http://localhost:" + port + path)).GET().build(),
                HttpResponse.BodyHandlers.ofString());
    }

    @Test
    void spaRouteServesIndex() throws Exception {
        HttpResponse<String> r = get("/lists/SCREEN");
        assertThat(r.statusCode()).isEqualTo(200);
        assertThat(r.headers().firstValue("content-type").orElse("")).startsWith("text/html");
        assertThat(r.body()).contains("<div id=\"root\">");
    }

    @Test
    void unknownApiIsNotSpa() throws Exception {
        HttpResponse<String> r = get("/api/nope");
        assertThat(r.statusCode()).isNotEqualTo(200);
        assertThat(r.headers().firstValue("content-type").orElse("")).doesNotStartWith("text/html");
    }

    @Test
    void missingAssetIsNotSpa() throws Exception {
        assertThat(get("/assets/missing.js").statusCode()).isEqualTo(404);
    }
}
