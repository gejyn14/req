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

    @Test
    void 을를_과와_으로로_followTheSameReading_andAClosingQuoteIsSkipped() {
        assertThat(Josa.object("TBL-00139")).isEqualTo("TBL-00139를");
        assertThat(Josa.object("'재제출'")).isEqualTo("'재제출'을");
        assertThat(Josa.object("이름")).isEqualTo("이름을");
        assertThat(Josa.with("화면")).isEqualTo("화면과");
        assertThat(Josa.with("프로그램")).isEqualTo("프로그램과");
        assertThat(Josa.with("BA 요구사항")).isEqualTo("BA 요구사항과");
        assertThat(Josa.with("테이블")).isEqualTo("테이블과");
        assertThat(Josa.with("엔터티")).isEqualTo("엔터티와");
        assertThat(Josa.toward("화면")).isEqualTo("화면으로");
        assertThat(Josa.toward("테이블")).isEqualTo("테이블로");
        assertThat(Josa.toward("분석중")).isEqualTo("분석중으로");
        assertThat(Josa.toward("반영완료")).isEqualTo("반영완료로");
        assertThat(Josa.toward("REQ-H-0001")).isEqualTo("REQ-H-0001로");
        assertThat(Josa.toward("REQ-H-0003")).isEqualTo("REQ-H-0003으로");
    }
}
