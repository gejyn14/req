package req.template;

import java.util.List;

/** Lookups for the core item fields, scoped to one project and one item type. */
public interface CoreContext extends CoercionContext {

    Long bizByCodeOrName(String text);

    Long systemByName(String name);

    /** The template's statuses; empty means any status is accepted. */
    List<String> statuses();
}
