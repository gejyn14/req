package req.change;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** NOTIFY's handler until notifications exist. FLOW is req.flow's FlowReactor, IMPACT req.impact's ImpactReactor. */
@Configuration(proxyBeanMethods = false)
class ConsumingLanes {

    @Bean
    ConsumingLane notifyLane() {
        return new ConsumingLane(Lane.NOTIFY);
    }
}
