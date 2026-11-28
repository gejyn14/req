package req.project;

import java.util.List;

/** hiddenTypes: the item types the project leaves out of the menu (ProjectService#hideTypes). */
public record ProjectView(long id, String code, String name, List<String> hiddenTypes) {}
