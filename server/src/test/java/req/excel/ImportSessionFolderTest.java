package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * bin/backup.sh and bin\backup.cmd take {@code <req.storage.dir>/imports} as the sign that a folder is the attachment
 * folder, so it must be there from the first start, before anyone imports a workbook.
 */
class ImportSessionFolderTest {

    @Test
    void theStorageFolderAndItsImportsFolderExistOnceTheServerStarts(@TempDir Path tmp) throws Exception {
        Path storage = tmp.resolve("files");

        new ImportSession(storage.toString(), Clock.systemUTC());

        assertThat(storage.resolve("imports")).isDirectory();
    }

    @Test
    void anExistingImportsFolderIsKept(@TempDir Path tmp) throws Exception {
        Path waiting = Files.createDirectories(tmp.resolve("files/imports")).resolve("a.xlsx");
        Files.writeString(waiting, "x");

        new ImportSession(tmp.resolve("files").toString(), Clock.systemUTC());

        assertThat(waiting).hasContent("x");
    }
}
