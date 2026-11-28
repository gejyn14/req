package req.project;

import java.util.List;

/**
 * hiddenTypes: the item types the project leaves out of the menu (ProjectService#hideTypes). remindDays: after how many days a
 * waiting 확인요청 or 영향확인 is told again in the bell, and every that many days after; 0 for never (ProjectService#setRemindDays).
 */
public record ProjectView(long id, String code, String name, List<String> hiddenTypes, int remindDays) {}
