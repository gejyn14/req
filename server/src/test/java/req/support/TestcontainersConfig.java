package req.support;

import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.context.annotation.Bean;
import org.testcontainers.postgresql.PostgreSQLContainer;

@TestConfiguration(proxyBeanMethods = false)
public class TestcontainersConfig {

    /**
     * The image when {@code req.test.postgres-image} is not set. A run against another major passes that property
     * through Gradle: {@code ./gradlew :server:test -PtestPostgresImage=postgres@sha256:...}.
     */
    public static final String DEFAULT_IMAGE = "postgres:16";

    /** One container per JVM, shared by every Spring context in the test run. */
    private static final PostgreSQLContainer POSTGRES =
            new PostgreSQLContainer(System.getProperty("req.test.postgres-image", DEFAULT_IMAGE));

    static {
        POSTGRES.start();
    }

    @Bean
    @ServiceConnection
    PostgreSQLContainer postgres() {
        return POSTGRES;
    }
}
