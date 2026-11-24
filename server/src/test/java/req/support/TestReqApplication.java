package req.support;

import org.springframework.boot.SpringApplication;
import req.ReqApplication;

/**
 * Dev/e2e entry point (`bootTestRun`): the application on a throwaway Testcontainers PostgreSQL, with its attachment
 * files in a throwaway folder too (unless {@code req.storage.dir} is given).
 */
public class TestReqApplication {

    public static void main(String[] args) {
        if (System.getProperty("req.storage.dir") == null && System.getenv("REQ_STORAGE_DIR") == null) {
            System.setProperty("req.storage.dir", TempStorage.dir().toString());
        }
        SpringApplication.from(ReqApplication::main).with(TestcontainersConfig.class).run(args);
    }
}
