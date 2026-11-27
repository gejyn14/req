package req.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.postgresql.PostgreSQLContainer;
import req.support.IntegrationTest;
import req.support.TestcontainersConfig;

@SpringBootTest(properties = {"spring.datasource.hikari.maximum-pool-size=" + IntegrationTest.TEST_POOL, IntegrationTest.NO_LANES,
        IntegrationTest.NO_THINNING, IntegrationTest.NO_RECORDING})
@Import(TestcontainersConfig.class)
class StartupChecksTest {

    @Autowired JdbcClient db;
    @Autowired PostgreSQLContainer postgres;

    /** Same container, other database. */
    private DataSource dataSourceFor(String database) {
        String url = postgres.getJdbcUrl().replaceFirst("/[^/?]+(\\?|$)", "/" + database + "$1");
        return new DriverManagerDataSource(url, postgres.getUsername(), postgres.getPassword());
    }

    @Test
    void hangulTrigramsPresentOnDefaultDatabase() {
        assertThatCode(() -> StartupChecks.verifyHangulTrigrams(db)).doesNotThrowAnyException();
        assertThat(db.sql("select array_length(show_trgm('증거금'),1)").query(Integer.class).single()).isGreaterThan(0);
    }

    @Test
    void cLocaleDatabaseIsRejected() {
        db.sql("create database c_locale_check template template0 encoding 'UTF8' lc_ctype 'C' lc_collate 'C'").update();
        JdbcClient c = JdbcClient.create(dataSourceFor("c_locale_check"));
        c.sql("create extension if not exists pg_trgm").update();
        assertThatThrownBy(() -> StartupChecks.verifyHangulTrigrams(c))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("LC_CTYPE");
    }

    @Test
    void everyConnectionRunsWithoutJit() {
        assertThat(db.sql("show jit").query(String.class).single()).isEqualTo("off");
    }

    @Test
    void flywayInstalledPgTrgm() {
        assertThat(db.sql("select count(*) from pg_extension where extname='pg_trgm'").query(Integer.class).single())
                .isEqualTo(1);
    }
}
