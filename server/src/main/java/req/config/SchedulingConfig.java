package req.config;

import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/** {@code @Scheduled} jobs: the nightly attachment file cleanup (req.attachment.BlobGc). */
@Configuration(proxyBeanMethods = false)
@EnableScheduling
public class SchedulingConfig {}
