# req 설치 안내 (폐쇄망)

이 묶음 하나로 req 서버가 돌아갑니다. Java 는 `runtime/` 에 들어 있어 따로 설치하지 않고, 인터넷 연결도 쓰지 않습니다.
따로 준비할 것은 PostgreSQL 16 하나입니다.

## 1. 묶음 구성

```
req/
  app/req.jar         서버 (웹 화면 포함)
  runtime/            Java 25 실행 환경 (Temurin JRE)
  bin/                Linux: req.sh, backup.sh   Windows: req.cmd, backup.cmd
  config/             application.yml (설정), jvm.options (JVM 옵션)
  docs/INSTALL.md     이 문서
  data/               첨부 파일 (data/files) 과 업로드 임시 폴더 (data/tmp)
  logs/               로그 (logs/req.log)
```

- 서버 메모리는 8GB 이상을 권합니다 (기본 `-Xmx4g`, `config/jvm.options`).
- 디스크는 첨부 파일이 쌓일 만큼 둡니다. `data/` 를 큰 디스크에 두려면 `req.storage.dir` 와 `spring.servlet.multipart.location` 을 그 디스크의 경로로 바꾸고 (4장), 백업 예약의 `REQ_STORAGE_DIR` 도 `req.storage.dir` 과 같은 경로로 바꿉니다 (7장).
- Linux 는 `/opt` 아래에, Windows 는 `C:\` 아래에 풀면 이 문서의 예와 같아집니다.
  - Linux: `sudo tar -xzf req-<버전>-linux-x64.tar.gz -C /opt` 로 풀면 `/opt/req` 가 됩니다.
  - Windows: zip 을 `C:\` 에 풀면 `C:\req` 가 됩니다. 탐색기의 "압축 풀기" 나 `tar.exe -xf req-<버전>-windows-x64.zip -C C:\` 를 씁니다.

## 2. PostgreSQL 16 설치 (오프라인 설치 파일)

인터넷이 되는 PC 에서 설치 파일을 받아 옮깁니다.

**Linux (RHEL, Rocky 계열)**

PostgreSQL 공식 저장소에서 RPM 네 개를 받습니다.
- `postgresql16`
- `postgresql16-libs`
- `postgresql16-server`
- `postgresql16-contrib`

한글 검색에 쓰는 `pg_trgm` 은 contrib 에 들어 있으니 빼면 안 됩니다.

```bash
sudo dnf install ./postgresql16-*.rpm          # 또는 sudo rpm -ivh postgresql16-*.rpm
sudo /usr/pgsql-16/bin/postgresql-16-setup initdb
sudo systemctl enable --now postgresql-16
locale -a | grep -i -E 'ko_KR|en_US' # 데이터베이스에 쓸 UTF-8 로캘이 OS 에 있는지 확인
```

`ko_KR.utf8` 이 없으면 `glibc-langpack-ko` RPM 도 함께 옮겨 설치합니다. `en_US.utf8` 을 쓸 거라면 `glibc-langpack-en` 입니다.

**Debian, Ubuntu**

`postgresql-16` 와 그 의존 패키지(.deb)를 옮겨 `sudo apt install ./*.deb` 로 설치합니다. 여기서는 contrib 가 기본 패키지에 들어 있습니다.

**Windows**

1. EDB 의 PostgreSQL 16 Windows 설치 파일(`postgresql-16.x-windows-x64.exe`)을 옮겨 실행합니다.
2. "Locale" 은 기본값이나 `Korean, Korea` 를 고릅니다.
3. 마지막의 Stack Builder 는 인터넷이 필요하니 건너뜁니다.

`pg_trgm` 은 기본으로 들어 있습니다.

**DB 와 req 가 다른 서버일 때**

PostgreSQL 의 `postgresql.conf` 와 `pg_hba.conf` 를 고칩니다.
- `postgresql.conf`: `listen_addresses` 에 DB 서버의 주소를 넣습니다.
- `pg_hba.conf`: req 서버 주소에서 오는 `req` 사용자를 `scram-sha-256` 으로 허용합니다.

**연결 수**: req 는 데이터베이스 연결을 최대 20개 엽니다(`config/application.yml` 의 `maximum-pool-size`). PostgreSQL 의 `max_connections` 기본값 100 이면 백업과 `psql` 까지 넉넉하니 그대로 두고, 이 값을 늘리거나 req 서버를 여러 대 둘 때만 `max_connections` 가 그 합보다 크도록 올립니다.

**JIT**: req 는 자기 연결에서 PostgreSQL 의 JIT 를 끕니다(`config/application.yml` 의 `options: -c jit=off`). 출시 리허설에서 JIT 를 켜 두면 주간 보고가 두 배 가까이 느렸고, 빨라진 화면은 없었습니다. `postgresql.conf` 의 `jit` 는 그대로 둡니다.

## 3. 데이터베이스 만들기

데이터베이스는 **UTF8 인코딩**과 **UTF-8 로캘**로 만듭니다. 한글 검색(pg_trgm)은 데이터베이스의 LC_CTYPE 이 한글을 글자로 다룰 때만 동작합니다.

`postgres` 사용자로 `psql` 에 들어가 실행합니다. Linux 에서는 `sudo -u postgres psql` 입니다.

```sql
CREATE ROLE req LOGIN;
\password req
-- Linux
CREATE DATABASE req OWNER req ENCODING 'UTF8'
  LC_COLLATE 'ko_KR.UTF-8' LC_CTYPE 'ko_KR.UTF-8' TEMPLATE template0;
-- Windows: 설치 때 고른 로캘을 그대로 씁니다. Windows 에서는 UTF8 데이터베이스에 그 로캘을 쓸 수 있습니다.
-- CREATE DATABASE req OWNER req ENCODING 'UTF8' TEMPLATE template0;
```

`\password req` 는 새 비밀번호를 두 번 묻고, 암호화해서 보냅니다. `CREATE ROLE ... PASSWORD '...'` 처럼 SQL 에 적은 비밀번호는 psql 기록 파일(`~/.psql_history`)과 서버 로그에 남을 수 있습니다. 이 비밀번호는 4장의 `spring.datasource.password` 와 7장의 비밀번호 파일에 적습니다.

확인:

```sql
SELECT datname, pg_encoding_to_char(encoding), datcollate, datctype FROM pg_database WHERE datname = 'req';
```

- `pg_trgm` 확장은 서버가 처음 시작할 때 스스로 만듭니다. PostgreSQL 13 이상에서 pg_trgm 은 데이터베이스 소유자가 만들 수 있는 확장입니다.
- 서버는 시작할 때마다 한글이 글자로 다뤄지는지 확인합니다. 로캘이 `C` 나 `POSIX` 처럼 맞지 않으면 시작을 거부하고, `logs/req.log` 에 LC_CTYPE 을 밝힌 다음 메시지를 남깁니다. 이때는 데이터베이스를 위의 로캘로 다시 만드세요.

  ```
  The database LC_CTYPE is 'C', which does not treat Hangul as letters, so Korean trigram search cannot work.
  Recreate the database with a UTF-8 LC_CTYPE such as ko_KR.UTF-8 or en_US.UTF-8 (and make sure pg_trgm is installed).
  ```

## 4. 설정 (`config/application.yml`)

파일 안의 한글 설명을 따라 고칩니다. 반드시 바꿀 것은 셋입니다.

| 키 | 값 |
| --- | --- |
| `spring.datasource.password` | 3장에서 정한 DB 비밀번호 (`CHANGE_ME` 를 바꿈) |
| `req.bootstrap.admin-password` | 첫 관리자 `admin` 의 비밀번호 (`CHANGE_ME` 를 바꿈) |
| `server.tomcat.remoteip.internal-proxies` | 사내 TLS 프록시의 IP 를 정규식으로. 예: `10\.1\.2\.3`, 둘이면 `10\.1\.2\.3\|10\.1\.2\.4`. 기본값 `127\.0\.0\.1` 은 프록시가 이 서버 안에 있을 때만 맞습니다 (6장) |

`req.bootstrap.admin-password` 는 이렇게 쓰입니다.
- 사용자가 하나도 없는 빈 데이터베이스로 처음 시작할 때만 쓰입니다. 이때 관리자 `admin` 을 이 비밀번호로 만듭니다.
- `admin` 은 첫 로그인 때 새 비밀번호를 정해야 합니다. 10자 이상, 영문과 숫자를 섞고, 아이디와 달라야 합니다.
- 값이 `CHANGE_ME` 그대로이면 서버가 시작하지 않습니다. 누구나 아는 비밀번호로 첫 로그인을 내주지 않기 위해서입니다. 로그에는 `req.bootstrap.admin-password is still the placeholder CHANGE_ME` 가 남습니다.
- 값을 비워 두면 서버가 1회용 비밀번호를 만들어 `logs/req.log` 에 남깁니다.
- 관리자가 생긴 뒤에는 이 값을 쓰지 않으니 첫 로그인 뒤 파일에서 지워도 됩니다.

나머지 설정은 다음과 같습니다.

| 키 | 기본값 | 뜻 |
| --- | --- | --- |
| `server.port` | `8080` | 서버가 받는 포트 |
| `spring.datasource.url` | `jdbc:postgresql://localhost:5432/req` | DB 주소 |
| `req.storage.dir` | `./data/files` | 첨부 파일 폴더. 백업 대상입니다 |
| `spring.servlet.multipart.location` | `./data/tmp` | 업로드를 받는 동안의 임시 폴더. 첨부 파일과 같은 디스크에 둡니다. 없으면 시작할 때 만듭니다 |
| `req.attachments.max-size` | `200MB` | 첨부 파일 하나의 최대 크기 |
| `req.mcp.enabled` | `true` | AI 연결 (MCP). 사용자가 내 계정에서 만든 토큰으로 AI 도구가 `/mcp` 에서 req 를 읽고 씁니다. `false` 이면 서버 전체에서 끕니다 |
| `server.forward-headers-strategy` | `native` | TLS 프록시가 붙이는 X-Forwarded-* 머리글을 읽습니다 (6장). 지우지 마세요 |
| `logging.file.name` | `logs/req.log` | 로그 파일 |

- 상대 경로는 번들 폴더 기준입니다. 시작 스크립트가 번들 폴더로 옮겨 가서 실행하기 때문입니다.
- 메모장으로 고칠 때는 UTF-8 로 저장합니다. `config/jvm.options` 는 BOM 없는 UTF-8 이어야 합니다.
- 프록시 없이 이 서버가 직접 HTTPS 를 받으려면 설정 파일 안의 `server.ssl.bundle` 과 `spring.ssl.bundle` 주석을 풉니다. 회사 인증서(PKCS12)는 `config/company.p12` 에 둡니다.

## 5. 시작과 중지

**Linux**

```bash
/opt/req/bin/req.sh          # 앞에서 실행. Ctrl+C 로 중지
curl http://127.0.0.1:8080/actuator/health    # {"status":"UP"...} 이면 정상
```

**Windows**

`C:\req\bin\req.cmd` 를 실행합니다. 창을 닫으면 중지됩니다.

처음 시작하면 데이터베이스 표를 만듭니다(마이그레이션). 다음 순서로 확인합니다.
1. 브라우저로 `https://사내주소/` 에 들어갑니다.
2. `admin` 과 4장에서 정한 비밀번호로 로그인합니다.
3. 새 비밀번호를 정합니다.

### Linux: systemd 서비스

```bash
sudo useradd --system --home-dir /opt/req --shell /usr/sbin/nologin req
sudo chown -R req:req /opt/req
sudo chmod 600 /opt/req/config/application.yml    # DB 비밀번호가 들어 있습니다
sudo mkdir -p /opt/req/data && sudo chown req:req /opt/req/data && sudo chmod 700 /opt/req/data
```

`config/application.yml` 은 `req` 사용자만 읽습니다. 묶음에도 600 으로 들어 있지만, 옮기는 길에 바뀌었을 수 있으니 한 번 더 맞춥니다. `data/` 도 `req` 사용자만 읽습니다. 첨부 파일과, 서버를 다시 시작하는 동안 로그인을 이어 주는 세션 파일(`data/sessions`)이 여기 있습니다.

`/etc/systemd/system/req.service`:

```ini
[Unit]
Description=req
After=network-online.target postgresql-16.service
Wants=network-online.target

[Service]
User=req
WorkingDirectory=/opt/req
ExecStart=/opt/req/bin/req.sh
# 중지(SIGTERM) 때 Java 는 143 으로 끝납니다
SuccessExitStatus=143
Restart=on-failure
RestartSec=10
# 동시 사용자 500명의 WebSocket 과 DB 연결을 넉넉히 받도록
LimitNOFILE=65536
TimeoutStopSec=60

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now req
sudo systemctl status req
journalctl -u req -f
```

로그는 journal 과 `logs/req.log` 양쪽에 남습니다.

`systemctl restart req` 로 다시 시작해도 사용자는 다시 로그인하지 않습니다. 서버가 멈출 때 로그인 세션을 `data/sessions` 에 두었다가 시작할 때 읽기 때문입니다(`config/application.yml` 의 `server.servlet.session.persistent`). 열려 있던 화면과 문서는 서버가 돌아오면 저절로 다시 연결되고, 그동안 쓴 내용은 그때 저장됩니다. 출시 리허설에서는 서버가 3.5초 만에 돌아왔고, 500명의 연결과 열린 문서 133개가 그 뒤 2초쯤 지나 모두 다시 붙었습니다. 다시 붙는 그 몇 초 동안은 문서 열기와 알림 수가 평소보다 느립니다(1초 안팎).

### Windows: 작업 스케줄러 "시작할 때"

`C:\req\config` 에는 DB 비밀번호가 든 파일이 있습니다. 관리자 PowerShell 에서 서버를 돌리는 계정(SYSTEM)과 Administrators 만 읽게 합니다.

```powershell
icacls C:\req\config /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /T
icacls C:\req\config    # NT AUTHORITY\SYSTEM 과 BUILTIN\Administrators 만 보이면 됩니다
New-Item -ItemType Directory -Force C:\req\data | Out-Null
icacls C:\req\data /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /T
```

- `*S-1-5-18` 은 SYSTEM, `*S-1-5-32-544` 는 Administrators 입니다. 이름 대신 번호를 쓰면 Windows 의 언어와 상관없이 맞습니다.
- 나중에 `config` 폴더에 만드는 파일(7장의 `pgpass.conf`)도 같은 권한을 받습니다.
- 이제 설정 파일은 메모장을 **관리자 권한으로 실행**해야 열고 고칠 수 있습니다.
- `C:\req\data` 도 같게 둡니다. 첨부 파일과, 서버를 다시 시작하는 동안 로그인을 이어 주는 세션 파일(`data\sessions`)이 여기 있습니다.

다음은 관리자 PowerShell 에서 실행합니다.

```powershell
$action   = New-ScheduledTaskAction -Execute 'C:\req\bin\req.cmd'
$trigger  = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName 'req' -Action $action -Trigger $trigger -Settings $settings -User 'SYSTEM' -RunLevel Highest
Start-ScheduledTask -TaskName 'req'
```

- `-ExecutionTimeLimit 0` 이 중요합니다. 기본값으로는 작업 스케줄러가 3일 뒤 서버를 끕니다.
- 중지: `Stop-ScheduledTask -TaskName 'req'`
- 프록시가 다른 서버에 있으면 방화벽에서 8080 을 **프록시에게만** 엽니다. 사용자 PC 가 8080 에 바로 붙으면 프록시를 건너뜁니다 (6장).

  ```powershell
  New-NetFirewallRule -DisplayName 'req' -Direction Inbound -Protocol TCP -LocalPort 8080 -RemoteAddress 10.1.2.3 -Action Allow
  ```

  `10.1.2.3` 은 프록시의 IP 로 바꿉니다. 프록시가 둘이면 `-RemoteAddress 10.1.2.3,10.1.2.4` 입니다.

## 6. 사내 TLS 프록시

브라우저는 사내 프록시에 HTTPS 로 붙고, 프록시가 TLS 를 끝내고 req 의 8080 으로 넘겨 줍니다. 프록시가 해 줄 일은 셋입니다.

1. **요청 본문 한도**를 `req.attachments.max-size`(200MB) 이상으로 둡니다. nginx 라면 `client_max_body_size` 입니다. 작으면 큰 첨부 파일이 프록시에서 413 으로 끊깁니다.
2. **`/ws` 의 WebSocket 업그레이드**를 넘깁니다. 실시간 동기화가 이 길을 씁니다.
3. **X-Forwarded-Proto, -Host, -Port, -For 를 붙입니다.** 서버는 이것으로 브라우저가 부른 주소와 사용자 PC 의 IP 를 압니다 (`server.forward-headers-strategy: native`). WebSocket 의 같은 출처 확인, 세션 쿠키의 Secure 표시, 감사 로그의 접속 IP 가 여기에 달려 있습니다. X-Forwarded-For 는 브라우저가 보낸 값을 버리고 `$remote_addr` 로 바꿔 씁니다. nginx 의 `$proxy_add_x_forwarded_for` 는 브라우저가 보낸 값 뒤에 덧붙이므로, 사용자가 꾸민 IP 가 그대로 남습니다.

서버는 `server.tomcat.remoteip.internal-proxies` 에 적은 주소(4장의 반드시 바꿀 값)에서 온 X-Forwarded-* 만 믿습니다.
- 프록시의 IP 만 적습니다. 사용자 PC 가 있는 대역을 적으면 누구나 감사 로그의 접속 IP 를 꾸밀 수 있습니다.
- 기본값 `127\.0\.0\.1` 은 프록시가 이 서버 안에 있을 때만 맞습니다.
  - 이때 프록시는 `proxy_pass http://127.0.0.1:8080` 처럼 IPv4 주소로 넘깁니다.
  - `localhost` 나 `[::1]` 로 넘기면 IPv6(`::1`)로 붙을 수 있습니다. 서버가 보는 주소 `0:0:0:0:0:0:0:1` 은 `127\.0\.0\.1` 과 맞지 않아, 아래처럼 프록시의 머리글을 모두 무시합니다.
- 다른 서버의 프록시를 적지 않으면 서버가 프록시의 머리글을 모두 무시합니다. 로그인과 화면은 되지만 다음이 보입니다.
  - 실시간 동기화가 붙지 않습니다. 다른 사람의 변경이 새로고침해야 보이고, 브라우저 개발자 도구에는 `/ws` 가 403 으로 남습니다.
  - 세션 쿠키에 Secure 가 붙지 않습니다.
  - 감사 로그의 접속 IP 가 모두 프록시의 IP 입니다.
- 프록시를 건너뛰지 못하게 방화벽에서 8080 을 프록시에게만 엽니다. Windows 는 5장의 규칙입니다. Linux 는 다음과 같습니다.

  ```bash
  # firewalld (RHEL, Rocky)
  sudo firewall-cmd --permanent --add-rich-rule='rule family="ipv4" source address="10.1.2.3" port port="8080" protocol="tcp" accept'
  sudo firewall-cmd --reload
  # ufw (Ubuntu)
  sudo ufw allow from 10.1.2.3 to any port 8080 proto tcp
  ```

  `10.1.2.3` 은 프록시의 IP 로 바꿉니다. 8080 을 모두에게 여는 규칙(`--add-port=8080/tcp`, `ufw allow 8080`)이 있으면 지웁니다.

nginx 예:

```nginx
server {
    listen 443 ssl;
    server_name req.example.co.kr;
    ssl_certificate     /etc/nginx/tls/req.crt;
    ssl_certificate_key /etc/nginx/tls/req.key;

    client_max_body_size 200m;          # req.attachments.max-size 이상

    location / {
        proxy_pass http://10.1.2.20:8080;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
        proxy_set_header X-Forwarded-Port  $server_port;
        proxy_set_header X-Forwarded-For   $remote_addr;    # 덧붙이지 않고 바꿔 씁니다
    }

    location /ws {
        proxy_pass http://10.1.2.20:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        "upgrade";
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
        proxy_set_header X-Forwarded-Port  $server_port;
        proxy_set_header X-Forwarded-For   $remote_addr;    # 덧붙이지 않고 바꿔 씁니다
        # 가만히 있는 탭의 연결은 오래 조용합니다(세션은 30분). nginx 기본 60초로는 계속 끊었다 다시 붙습니다.
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

## 7. 백업

백업할 것은 둘입니다.
- **데이터베이스**
- **첨부 파일 폴더** (`req.storage.dir`, 기본 `data/files`)

복원할 때는 같은 시각에 만든 둘을 함께 씁니다. `bin/backup.sh` 와 `bin\backup.cmd` 가 둘을 한 번에 만듭니다.

```
<BACKUP_DIR>/req-YYYYMMDD-HHMM.dump            pg_dump -Fc
<BACKUP_DIR>/req-YYYYMMDD-HHMM-files.tar.gz    첨부 파일 폴더
```

- 각각 최근 14개만 남기고 오래된 것은 지웁니다. 이 이름 형식의 파일만 지우니, 손으로 만든 다른 백업은 남습니다.
- 한 백업 폴더에서는 한 번에 하나만 돕니다. 손으로 돌린 백업이 예약 백업과 겹치면 뒤에 시작한 것이 `백업 중단:` 으로 멈추고, 아무것도 만들거나 지우지 않습니다.
- 둘 다 다 만든 뒤에야 제 이름을 갖습니다. 중간에 실패하면 짝이 없는 한쪽도 남지 않습니다.
- 백업에는 데이터베이스 전체와 첨부 파일이 들어 있습니다. Linux 의 `backup.sh` 는 백업 파일을 돌린 사용자만 읽게(600) 만듭니다. Windows 의 `backup.cmd` 는 그렇게 하지 못하고 백업 폴더의 권한을 따르니, 아래 Windows 절처럼 폴더를 막아 둡니다.
- `imports` 폴더(가져오는 중인 엑셀)는 묶지 않습니다. 되살린 서버가 시작할 때 다시 만듭니다.
- 데이터베이스를 먼저 받고 첨부 파일을 받습니다. 첨부 파일은 한 번 쓰이면 바뀌지 않으므로, 그사이 올라온 파일이 더 들어갈 뿐입니다.
- 백업 폴더는 다른 디스크나 다른 서버로 한 번 더 복사해 두기를 권합니다.

스크립트가 읽는 환경 변수:

| 변수 | 뜻 | 기본값 |
| --- | --- | --- |
| `BACKUP_DIR` | 백업 폴더 (필수) | 없음 |
| `PG_BIN` | `pg_dump` 와 `psql` 이 있는 폴더 | PATH 에서 찾음 |
| `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE` | DB 접속 정보 | `localhost`, `5432`, `req`, `req` |
| `PGPASSFILE` | 비밀번호 파일. 한 줄 `호스트:포트:DB:사용자:비밀번호`. 비밀번호를 묻지 않습니다 | PostgreSQL 기본 위치 |
| `REQ_STORAGE_DIR` | 첨부 파일 폴더. `req.storage.dir` 과 같아야 합니다 | 번들 폴더의 `data/files` |

`REQ_STORAGE_DIR` 이 첨부 파일 폴더가 아니면 백업은 아무것도 만들거나 지우지 않고 실패합니다. 빈 폴더를 묶고 성공으로 끝나면 14일 뒤에는 좋은 첨부 파일 백업이 모두 밀려나기 때문입니다. 다음 셋 가운데 하나면 첨부 파일 폴더가 아니라고 봅니다.
- 폴더가 없습니다.
- 폴더에 `imports` 폴더가 없습니다. req 서버는 시작할 때마다 첨부 파일 폴더에 `imports` 를 만듭니다.
- 데이터베이스에는 첨부 파일이 있는데 폴더에는 하나도 없습니다.

이때 `backup.log` 에는 `백업 중단:` (Windows 는 `Backup stopped:`) 으로 시작하는 줄이 남습니다. `req.storage.dir` 을 옮겼다면 예약 작업의 `REQ_STORAGE_DIR` 도 함께 바꿉니다.

다음 때도 같은 줄을 남기고 아무것도 만들거나 지우지 않습니다. 줄에 이유가 적혀 있습니다.
- `psql` 이나 `pg_dump` 가 없습니다: `PG_BIN` 을 PostgreSQL 의 bin 폴더로 지정합니다.
- 데이터베이스에 접속하지 못했습니다: 바로 위의 `psql` 메시지를 보고 접속 정보와 비밀번호 파일을 확인합니다.
- 같은 백업 폴더에서 다른 백업이 돌고 있습니다: 그 백업이 끝난 뒤 다시 실행합니다.

예약 시각은 **02:00** 을 권합니다. 03:00 에는 서버가 더는 쓰이지 않는 첨부 파일을 지우니 그 시각은 피합니다.

### Linux: cron

```bash
sudo install -o req -g req -m 600 /dev/null /opt/req/config/.pgpass
sudo -u req vi /opt/req/config/.pgpass    # 한 줄: localhost:5432:req:req:DB-비밀번호
sudo chmod 600 /opt/req/config/application.yml /opt/req/config/.pgpass
ls -l /opt/req/config                      # 두 파일 모두 -rw------- req req
sudo -u req crontab -e
```

- 비밀번호는 편집기로 적습니다. `echo` 처럼 명령줄에 쓴 비밀번호는 셸 기록(`~/.bash_history`)과 다른 사용자도 보는 `ps` 에 남습니다.
- `install -m 600` 은 처음부터 `req` 만 읽는 빈 파일을 만듭니다. 비밀번호가 다른 사용자에게 읽히는 틈이 없습니다.

```
0 2 * * * BACKUP_DIR=/backup/req REQ_STORAGE_DIR=/opt/req/data/files PG_BIN=/usr/pgsql-16/bin PGPASSFILE=/opt/req/config/.pgpass /opt/req/bin/backup.sh >> /opt/req/logs/backup.log 2>&1
```

- `REQ_STORAGE_DIR` 은 `req.storage.dir` 과 같은 폴더입니다. 옮기지 않았다면 `/opt/req/data/files` 입니다.
- `/backup/req` 는 `req` 사용자가 쓸 수 있어야 합니다. 한 번 손으로 실행해 확인합니다.
- 백업 파일은 `req` 만 읽을 수 있습니다. 다른 디스크나 서버로 복사하는 작업도 `req` 나 root 로 돌립니다.

```bash
sudo -u req env BACKUP_DIR=/backup/req REQ_STORAGE_DIR=/opt/req/data/files PG_BIN=/usr/pgsql-16/bin PGPASSFILE=/opt/req/config/.pgpass /opt/req/bin/backup.sh
```

### Windows: 작업 스케줄러

`backup.cmd` 는 Windows 에 들어 있는 `tar.exe` 로 첨부 파일을 묶습니다. Windows 10 1803 이상, Windows Server 2019 이상에 있습니다.

1. 메모장을 관리자 권한으로 실행해 `C:\req\config\pgpass.conf` 에 한 줄을 적습니다: `localhost:5432:req:req:DB-비밀번호`. 5장에서 `C:\req\config` 를 SYSTEM 과 Administrators 만 읽게 했으니 이 파일도 그렇습니다.
2. 다음 내용으로 `C:\req\config\backup-task.cmd` 를 만듭니다.

   ```bat
   @echo off
   set "BACKUP_DIR=D:\backup\req"
   set "REQ_STORAGE_DIR=C:\req\data\files"
   set "PG_BIN=C:\Program Files\PostgreSQL\16\bin"
   set "PGPASSFILE=C:\req\config\pgpass.conf"
   call C:\req\bin\backup.cmd >> C:\req\logs\backup.log 2>&1
   ```

   `REQ_STORAGE_DIR` 은 `req.storage.dir` 과 같은 폴더입니다. 옮기지 않았다면 `C:\req\data\files` 입니다. 이 파일에는 한글을 적지 않습니다 (cmd.exe 가 UTF-8 로 읽지 않습니다).

3. 백업 폴더를 만들고, `C:\req\config` 처럼 SYSTEM 과 Administrators 만 읽게 합니다 (관리자 PowerShell). 백업에는 데이터베이스 전체와 첨부 파일이 들어 있습니다.

   ```powershell
   New-Item -ItemType Directory -Force D:\backup\req
   icacls D:\backup\req /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /T
   ```

4. 관리자 PowerShell 에서 매일 02:00 작업을 만듭니다.

   ```powershell
   $action  = New-ScheduledTaskAction -Execute 'C:\req\config\backup-task.cmd'
   $trigger = New-ScheduledTaskTrigger -Daily -At 2:00
   Register-ScheduledTask -TaskName 'req-backup' -Action $action -Trigger $trigger -User 'SYSTEM' -RunLevel Highest
   Start-ScheduledTask -TaskName 'req-backup'    # 한 번 실행해 D:\backup\req 와 logs\backup.log 확인
   ```

## 8. 복원

같은 시각의 `.dump` 와 `-files.tar.gz` 를 함께 씁니다. 예: `req-20261125-0200`. 이름의 시각은 백업을 만든 서버의 시계와 시간대를 따릅니다.

아래 순서를 지킵니다. 이 절차는 묶음을 만들 때마다 그대로 시험합니다: 새 데이터베이스와 빈 폴더에 되살리고, 그 위에서 서버를 띄워 로그인하고, 목록을 읽고, 백업 전에 올린 첨부 파일을 내려받아 바이트까지 같은지 봅니다.

1. 서버를 중지합니다. 되살리는 동안 사용자가 쓰면 그 내용은 사라집니다.
2. 데이터베이스를 3장과 같은 로캘로 다시 만들고 되살립니다. `pg_restore` 는 `req` 의 DB 비밀번호를 묻습니다. 백업 파일은 `req` 만(Windows 는 관리자만) 읽을 수 있으니, Linux 는 `req` 로, Windows 는 관리자 권한 명령 프롬프트에서 실행합니다.

   ```bash
   # Linux
   sudo -u postgres dropdb req
   sudo -u postgres createdb -O req -E UTF8 --locale=ko_KR.UTF-8 -T template0 req
   sudo -u req pg_restore -h localhost -U req -d req --no-owner --exit-on-error --single-transaction /backup/req/req-20261125-0200.dump
   ```

   ```bat
   rem Windows (관리자 권한 명령 프롬프트, C:\Program Files\PostgreSQL\16\bin 에서)
   dropdb -U postgres req
   createdb -U postgres -O req -E UTF8 -T template0 req
   pg_restore -h localhost -U req -d req --no-owner --exit-on-error --single-transaction D:\backup\req\req-20261125-0200.dump
   ```

   - `--exit-on-error --single-transaction`: 하나라도 실패하면 아무것도 들이지 않고 멈춥니다. 이 둘이 없으면 `pg_restore` 는 오류를 건너뛰며 끝까지 가므로, 반쯤 되살린 데이터베이스로 서버가 시작할 수 있습니다. 실패하면 메시지를 보고 고친 뒤 `dropdb` 부터 다시 합니다.
   - `--no-owner`: 되살린 표의 주인은 되살린 사용자 `req` 입니다. `req` 는 슈퍼유저가 아니어도 됩니다. 한글 검색의 `pg_trgm` 은 데이터베이스 소유자가 만들 수 있지만, 이 PostgreSQL 에 contrib 가 설치돼 있어야 합니다 (2장).
   - 시각은 모두 시간대와 함께(UTC 기준) 저장됩니다. 시간대가 다른 서버에 되살려도 바뀌지 않습니다.

3. 첨부 파일 폴더를 비우고 풉니다. 첨부 파일 폴더를 다른 디스크로 옮기고 링크를 남겼다면, 링크를 지우지 말고 링크가 가리키는 폴더를 비웁니다. 링크를 지우고 새로 만든 폴더는 원래 디스크에 생깁니다.

   ```bash
   # Linux: data/files 가 링크여도 그 링크가 가리키는 폴더를 비웁니다
   FILES="$(readlink -f /opt/req/data/files)"
   sudo find "$FILES" -mindepth 1 -delete
   sudo tar -xzf /backup/req/req-20261125-0200-files.tar.gz -C "$FILES"
   sudo chown -R req:req "$FILES"
   ```

   ```powershell
   # Windows (관리자 PowerShell): 폴더는 두고 안의 것만 지웁니다
   Get-ChildItem C:\req\data\files -Force | Remove-Item -Recurse -Force
   tar.exe -xzf D:\backup\req\req-20261125-0200-files.tar.gz -C C:\req\data\files
   ```

   묶음에는 `imports` 폴더가 없습니다. 서버가 4단계에서 시작할 때 만듭니다. 백업 스크립트는 이 폴더가 있어야 돌므로, 다음 백업 전에 서버를 한 번 시작해야 합니다.

4. 서버를 시작합니다. `admin` 이나 다른 사용자로 로그인해 목록 하나를 열고, 첨부 파일 하나를 내려받아 봅니다. 비밀번호는 백업했을 때의 것입니다.

## 9. 업그레이드

1. 먼저 백업합니다. 7장의 스크립트를 손으로 한 번 실행합니다.
2. 서버를 중지합니다 (`systemctl stop req`, `Stop-ScheduledTask -TaskName 'req'`).
3. 새 묶음을 다른 폴더에 풀고 `app/` 과 `runtime/` 을 새 것으로 바꿉니다. `bin/` 과 `docs/` 도 바꿉니다.
   - `config/`, `data/`, `logs/` 는 그대로 둡니다.
   - 새 묶음의 `config/application.yml` 에 새 키가 있으면 옮겨 적습니다.
   - Linux 는 바꾼 뒤 `chown -R req:req /opt/req` 를 다시 합니다.
4. 서버를 시작합니다. 데이터베이스 마이그레이션은 시작할 때 저절로 돕니다.
   - 댓글 검색 열(V11)이 없던 버전에서 올리면, 첫 시작 때 댓글 표 전체를 다시 씁니다. 댓글이 많으면 첫 시작이 평소보다 오래 걸립니다.
   - 로그에 `Migrating schema "public" to version "11 - comment search text"` 가 보이면 끝날 때까지 끄지 말고 기다립니다.
   - systemd 의 `Restart=on-failure` 는 시작 중에 서버를 끄지 않습니다.
5. 업그레이드 전부터 열려 있던 브라우저 탭에는 "새 버전이 있습니다 · 새로고침" 이 뜹니다. 누르면 새 화면으로 바뀝니다.

## 10. 문제가 생기면

- 먼저 `logs/req.log` 를 봅니다. 상태는 `http://127.0.0.1:8080/actuator/health` 로 확인합니다.
- **시작하지 않음**: 로그에서 원인을 찾습니다.
  - `LC_CTYPE`: 3장
  - `CHANGE_ME`: 4장
  - DB 접속 오류: `spring.datasource.*` 와 `pg_hba.conf`
- **큰 첨부 파일만 실패 (413)**: 프록시의 요청 본문 한도를 봅니다 (6장).
- **실시간 동기화가 계속 끊김, 또는 `/ws` 가 403**: 프록시의 WebSocket 업그레이드와 X-Forwarded-* 머리글, `internal-proxies` 를 봅니다 (6장).
- **감사 로그의 접속 IP 가 모두 프록시의 IP**: `server.tomcat.remoteip.internal-proxies` 에 프록시 IP 를 적었는지 봅니다 (4장, 6장).
- **백업이 `백업 중단:` (Windows 는 `Backup stopped:`) 으로 실패**: 줄에 적힌 이유를 봅니다 (7장).
  - 첨부 파일 폴더가 아니라고 하면 `REQ_STORAGE_DIR` 이 `req.storage.dir` 과 같은 폴더인지 봅니다.
  - `psql` 을 찾지 못했다고 하면 `PG_BIN` 을, 접속하지 못했다고 하면 접속 정보와 비밀번호 파일을 봅니다.
  - 다른 백업이 돌고 있다고 하면 그 백업이 끝난 뒤 다시 실행합니다.
