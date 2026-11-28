package req.auth;

import java.util.Set;

/** Gives an account its 업무 (req.project.ProjectService), so a new account and its 업무 are one transaction. */
public interface BizAssigner {

    void assignBiz(long userId, Set<Long> bizIds);
}
