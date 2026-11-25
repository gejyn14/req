package req.change;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** The lanes' handlers until their reactions exist (영향확인, notifications). FLOW is req.flow's FlowReactor. */
@Configuration(proxyBeanMethods = false)
class ConsumingLanes {

    @Bean
    ConsumingLane impactLane() {
        return new ConsumingLane(Lane.IMPACT);
    }

    @Bean
    ConsumingLane notifyLane() {
        return new ConsumingLane(Lane.NOTIFY);
    }
}
