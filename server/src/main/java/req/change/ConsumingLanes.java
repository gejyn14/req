package req.change;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** The lanes' handlers until their reactions exist (flow, 영향확인, notifications). */
@Configuration(proxyBeanMethods = false)
class ConsumingLanes {

    @Bean
    ConsumingLane flowLane() {
        return new ConsumingLane(Lane.FLOW);
    }

    @Bean
    ConsumingLane impactLane() {
        return new ConsumingLane(Lane.IMPACT);
    }

    @Bean
    ConsumingLane notifyLane() {
        return new ConsumingLane(Lane.NOTIFY);
    }
}
