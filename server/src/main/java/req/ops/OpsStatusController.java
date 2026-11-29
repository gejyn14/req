package req.ops;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.project.Permissions;

/**
 * 서버 점검: what the VM's watcher has found wrong, such as the disk filling, the backups stopping or the certificate
 * expiring (a server that is down shows nothing, so mail and the journal tell that one). The web shows it to admins as a
 * banner, as they sign in often and the site may have no mail relay. Only {@link Role#ADMIN}: it is about the server,
 * not the project.
 */
@RestController
public class OpsStatusController {

    private final OpsStatusFile file;

    OpsStatusController(OpsStatusFile file) {
        this.file = file;
    }

    @GetMapping("/api/admin/ops-status")
    OpsStatusFile.Status status(UserPrincipal me) {
        if (me.role() != Role.ADMIN) throw Permissions.forbidden();
        return file.read();
    }
}
