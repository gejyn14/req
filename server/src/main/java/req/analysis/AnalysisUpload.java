package req.analysis;

import java.util.List;
import java.util.Map;

/**
 * A 현행 분석 file as the browser sends it (docs/import/analysis.md is the file's own shape). The browser reads the JSON
 * files of the upload and each item's markdown, and turns the markdown into the editor's document with the app's own
 * markdown import: so {@code document.doc} is ProseMirror JSON, and each {@code item:<유형>/<코드>} link in it is an
 * itemMention chip with a negative id that {@code document.refs} names. {@code problems}: what the browser found
 * already (a file that is not JSON, a missing .md file); the server adds its own and writes nothing while there is any.
 */
public record AnalysisUpload(String fileName, String format, String analyzedAt, String tool, List<Problem> problems, List<Entry> items) {

    public AnalysisUpload {
        problems = problems == null ? List.of() : problems;
        items = items == null ? List.of() : items;
    }

    /** One item of the file; {@code file} and {@code index}: where it is, for the problems. */
    public record Entry(String file, Integer index, String type, String biz, String code, String name, String system, Map<String, Object> fields,
            List<Child> children, Map<String, Object> links, Document document) {

        public Entry {
            fields = fields == null ? Map.of() : fields;
            children = children == null ? List.of() : children;
            links = links == null ? Map.of() : links;
        }
    }

    /** A child row (화면 IO 항목, 컬럼, 속성, 모듈 IO 항목): its type is its parent's child type. */
    public record Child(String code, String name, Map<String, Object> fields) {

        public Child {
            fields = fields == null ? Map.of() : fields;
        }
    }

    /** {@code file}: the .md file it came from, if any; {@code markdown}: as written. */
    public record Document(String file, String markdown, Map<String, Object> doc, List<Ref> refs) {

        public Document {
            refs = refs == null ? List.of() : refs;
        }
    }

    /** An {@code item:<유형>/<코드>} link of a document: its chip carries {@code id} (negative) until the run resolves it. */
    public record Ref(long id, String type, String code) {}

    /** What is wrong, and where: the file, the item (its code, or its place in the file) and the field. */
    public record Problem(String file, String item, String field, String message) {}
}
