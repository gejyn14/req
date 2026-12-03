package req.deck;

import java.awt.Font;
import java.awt.FontFormatException;
import java.awt.GraphicsEnvironment;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Locale;
import java.util.stream.Stream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The Korean font slides are drawn in. The server image carries Noto Sans KR among its system fonts (맑은 고딕 may not be
 * given away); {@code req.decks.fonts} names a folder of more fonts to load, as the dev server does from the repo.
 */
@Component
class DeckFonts {

    static final String NOTO = "Noto Sans KR";
    private static final Logger log = LoggerFactory.getLogger(DeckFonts.class);
    private final String family;

    DeckFonts(@Value("${req.decks.fonts:}") String dir) {
        if (!dir.isBlank()) load(Path.of(dir));
        boolean has = Arrays.asList(GraphicsEnvironment.getLocalGraphicsEnvironment().getAvailableFontFamilyNames(Locale.ROOT)).contains(NOTO);
        family = has ? NOTO : null;
        if (!has) log.warn("{} is not installed; slides are drawn in the fonts they name, or the JVM's default", NOTO);
    }

    /** The family every slide font is drawn in; null to keep each slide's own. */
    String family() {
        return family;
    }

    private static void load(Path dir) {
        if (!Files.isDirectory(dir)) {
            log.warn("req.decks.fonts {} is not a folder", dir.toAbsolutePath());
            return;
        }
        GraphicsEnvironment env = GraphicsEnvironment.getLocalGraphicsEnvironment();
        try (Stream<Path> files = Files.list(dir)) {
            files.filter(f -> f.getFileName().toString().toLowerCase(Locale.ROOT).matches(".*\\.(otf|ttf)")).sorted().forEach(f -> {
                try {
                    env.registerFont(Font.createFont(Font.TRUETYPE_FONT, f.toFile()));
                } catch (IOException | FontFormatException e) {
                    log.warn("Could not load the font {}", f, e);
                }
            });
        } catch (IOException e) {
            log.warn("Could not list the fonts in {}", dir, e);
        }
    }
}
