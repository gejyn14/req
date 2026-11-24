package req.support;

import org.springframework.boot.SpringApplication;
import req.ReqApplication;

/** Dev/e2e entry point (`bootTestRun`): the application on a throwaway Testcontainers PostgreSQL. */
public class TestReqApplication {

    public static void main(String[] args) {
        SpringApplication.from(ReqApplication::main).with(TestcontainersConfig.class).run(args);
    }
}
