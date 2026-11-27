package req.common;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class JosaTest {

    @Test
    void aCodeIsReadByItsLastDigitOrLetter() {
        assertThat(Josa.topic("REQ-H-09999")).isEqualTo("REQ-H-09999는");
        assertThat(Josa.topic("REQ-B-0001")).isEqualTo("REQ-B-0001은");
        assertThat(Josa.topic("REQ-B-0002")).isEqualTo("REQ-B-0002는");
        assertThat(Josa.topic("CUST_ID")).isEqualTo("CUST_ID는");
        assertThat(Josa.topic("TB_COL")).isEqualTo("TB_COL은");
        assertThat(Josa.subject("원장 목표")).isEqualTo("원장 목표가");
        assertThat(Josa.topic("관련 요구사항")).isEqualTo("관련 요구사항은");
    }
}
