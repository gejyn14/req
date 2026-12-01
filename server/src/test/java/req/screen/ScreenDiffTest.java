package req.screen;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class ScreenDiffTest {

    @Test
    void theSameFileHasNoHunks() {
        ScreenDiff.Result d = ScreenDiff.of(1, 2, "index.html", "a\nb\n", "a\nb\n");
        assertThat(d.hunks()).isEmpty();
        assertThat(d.added()).isZero();
    }

    @Test
    void aChangeInTheMiddleShowsWithThreeLinesAroundIt() {
        String a = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";
        String b = "1\n2\n3\n4\n5x\n6\n7\n8\n9\n";
        ScreenDiff.Result d = ScreenDiff.of(1, 2, "index.html", a, b);
        assertThat(d.unified()).isEqualTo("""
                --- 판 1 index.html
                +++ 판 2 index.html
                @@ -2,7 +2,7 @@
                 2
                 3
                 4
                -5
                +5x
                 6
                 7
                 8
                """);
    }

    @Test
    void changesFarApartGetHunksOfTheirOwn_andCloseOnesShareOne() {
        StringBuilder a = new StringBuilder(), b = new StringBuilder();
        for (int i = 1; i <= 30; i++) {
            a.append(i).append('\n');
            b.append(i == 3 || i == 6 || i == 25 ? i + "x" : String.valueOf(i)).append('\n');
        }
        ScreenDiff.Result d = ScreenDiff.of(1, 2, "p.html", a.toString(), b.toString());
        assertThat(d.hunks()).hasSize(2);
        assertThat(d.added()).isEqualTo(3);
        assertThat(d.removed()).isEqualTo(3);
    }

    @Test
    void aFileOnlyTheNewerVersionHasIsAddedWhole() {
        ScreenDiff.Result d = ScreenDiff.of(1, 2, "app.css", null, "p {}\nb {}\n");
        assertThat(d.fromMissing()).isTrue();
        assertThat(d.added()).isEqualTo(2);
        assertThat(d.hunks().getFirst().fromStart()).isZero();
        assertThat(d.unified()).startsWith("--- 판 1 (없음)\n+++ 판 2 app.css\n@@ -0,0 +1,2 @@\n+p {}\n+b {}\n");
    }
}
