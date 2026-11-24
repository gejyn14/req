package req.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.simple.JdbcClient;

@Configuration(proxyBeanMethods = false)
public class StartupChecks {

    private static final Logger log = LoggerFactory.getLogger(StartupChecks.class);

    @Bean
    ApplicationRunner hangulTrigramCheck(JdbcClient db) {
        return args -> verifyHangulTrigrams(db);
    }

    /**
     * pg_trgm only indexes characters that the database's LC_CTYPE classifies as letters. In a "C" locale Hangul is
     * not, so Korean search would silently return nothing. Refuse to start instead.
     */
    public static void verifyHangulTrigrams(JdbcClient db) {
        String lcCtype = db.sql("select datctype from pg_database where datname = current_database()")
                .query(String.class).single();
        log.info("database lc_ctype = {}", lcCtype);
        int trigrams = db.sql("select coalesce(array_length(show_trgm('증거금'), 1), 0)")
                .query(Integer.class).single();
        if (trigrams == 0) {
            throw new IllegalStateException("The database LC_CTYPE is '" + lcCtype + "', which does not treat Hangul as "
                    + "letters, so Korean trigram search cannot work. Recreate the database with a UTF-8 LC_CTYPE "
                    + "such as ko_KR.UTF-8 or en_US.UTF-8 (and make sure pg_trgm is installed).");
        }
    }
}
