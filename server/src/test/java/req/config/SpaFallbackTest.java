package req.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Import;
import req.support.IntegrationTest;
import req.support.TestcontainersConfig;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"spring.datasource.hikari.maximum-pool-size=" + IntegrationTest.TEST_POOL, IntegrationTest.NO_LANES,
                IntegrationTest.NO_THINNING, IntegrationTest.NO_RECORDING})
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

    private static List<String> cacheControl(HttpResponse<String> r) {
        return Arrays.stream(r.headers().firstValue("cache-control").orElse("").split(",")).map(String::trim).toList();
    }

    /** Vite names every file under /assets by its content: a changed file is a new name, so one name never needs asking again. */
    @Test
    void hashedAssetsAreKeptAYearWithoutRevalidating() throws Exception {
        HttpResponse<String> r = get("/assets/app-T3st1234.js");
        assertThat(r.statusCode()).isEqualTo(200);
        assertThat(cacheControl(r)).containsExactlyInAnyOrder("public", "max-age=31536000", "immutable");
        assertThat(r.headers().firstValue("pragma").orElse("")).doesNotContain("no-cache");
        assertThat(r.headers().firstValue("expires").orElse("")).isNotEqualTo("0");
    }

    /** index.html names the build's files, so it is fetched again every time: an open tab finds a new version at once. */
    @Test
    void indexHtmlIsNotCached() throws Exception {
        for (String path : List.of("/", "/lists/SCREEN")) {
            HttpResponse<String> r = get(path);
            assertThat(r.body()).as(path).contains("<div id=\"root\">");
            assertThat(cacheControl(r)).as(path).contains("no-cache", "no-store").doesNotContain("immutable");
        }
    }

    /** A file the build no longer has (an old tab after a redeploy) must not be remembered as missing. */
    @Test
    void aMissingAssetIsNotCached() throws Exception {
        HttpResponse<String> r = get("/assets/missing-0ld.js");
        assertThat(r.statusCode()).isEqualTo(404);
        assertThat(cacheControl(r)).doesNotContain("immutable", "public");
    }
}
