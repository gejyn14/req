@echo off
rem req backup: pg_dump -Fc of the database and a tar.gz of the attachment folder (req.storage.dir) into BACKUP_DIR.
rem   BACKUP_DIR\req-YYYYMMDD-HHMM.dump           database
rem   BACKUP_DIR\req-YYYYMMDD-HHMM-files.tar.gz   attachment files
rem Keeps the newest 14 of each and deletes the older ones (only files named like these).
rem
rem Environment variables
rem   BACKUP_DIR       folder for the backups (required; preferably on another disk)
rem   PG_BIN           folder of pg_dump.exe and psql.exe, e.g. C:\Program Files\PostgreSQL\16\bin (else on PATH)
rem   PGHOST, PGPORT, PGUSER, PGDATABASE   connection (default localhost, 5432, req, req)
rem   PGPASSFILE       password file (host:port:database:user:password); the password is never asked for
rem   REQ_STORAGE_DIR  attachment folder (default: bundle folder\data\files; must match req.storage.dir)
rem A wrong attachment folder (missing, without the imports folder, or without one file while the database has some)
rem stops the run before anything is written or deleted: an empty archive that "succeeds" would push out the good ones.
rem The files archive uses the tar.exe built into Windows 10 1803+ and Windows Server 2019+.
rem This file stays ASCII: cmd.exe reads it in the console code page.
setlocal EnableExtensions
cd /d "%~dp0.."

if not defined BACKUP_DIR (
  echo Set BACKUP_DIR to the backup folder. 1>&2
  exit /b 1
)
if not defined PGHOST set "PGHOST=localhost"
if not defined PGPORT set "PGPORT=5432"
if not defined PGUSER set "PGUSER=req"
if not defined PGDATABASE set "PGDATABASE=req"
if not defined REQ_STORAGE_DIR set "REQ_STORAGE_DIR=%CD%\data\files"
set "PG_DUMP=pg_dump.exe"
if defined PG_BIN set "PG_DUMP=%PG_BIN%\pg_dump.exe"
set "PSQL=psql.exe"
if defined PG_BIN set "PSQL=%PG_BIN%\psql.exe"

rem The req server makes the imports folder in the attachment folder at every start.
if not exist "%REQ_STORAGE_DIR%\imports\" goto notstorage

set "STAMP="
for /f %%t in ('powershell -NoProfile -NonInteractive -Command "Get-Date -Format yyyyMMdd-HHmm"') do set "STAMP=%%t"
if not defined STAMP (
  echo Could not read the current time. 1>&2
  exit /b 1
)
if not exist "%BACKUP_DIR%" mkdir "%BACKUP_DIR%" || exit /b 1
set "DUMP=%BACKUP_DIR%\req-%STAMP%.dump"
set "FILES=%BACKUP_DIR%\req-%STAMP%-files.tar.gz"
set "COUNT=%BACKUP_DIR%\req-%STAMP%.count"

rem Attachment files sit at folder\ab\cd\sha256 (the first 2 and next 2 characters of the name). If the database has
rem some and the folder none, it is another folder.
"%PSQL%" --no-password -XAtq -c "select count(*) from blob_file" > "%COUNT%"
if errorlevel 1 goto failed
set "BLOBS=0"
set /p BLOBS=<"%COUNT%"
del /q "%COUNT%"
set "FOUND="
for /d %%d in ("%REQ_STORAGE_DIR%\*") do (
  if not defined FOUND if /i not "%%~nxd"=="imports" (
    dir /b /s /a-d "%%d" >nul 2>&1 && set "FOUND=1"
  )
)
if %BLOBS% GTR 0 if not defined FOUND goto noblobs

rem A file gets its name only when complete, so a failed run never pushes out a good backup.
"%PG_DUMP%" --no-password -Fc -f "%DUMP%.partial"
if errorlevel 1 goto failed
move /y "%DUMP%.partial" "%DUMP%" >nul || goto failed
rem Only the temp files of uploads in progress (.upload-*) change; stored attachment files never do.
"%SystemRoot%\System32\tar.exe" --exclude=.upload-* -czf "%FILES%.partial" -C "%REQ_STORAGE_DIR%" .
if errorlevel 1 goto failed
move /y "%FILES%.partial" "%FILES%" >nul || goto failed

rem Newest first by date; everything after the first 14 goes.
for /f "skip=14 delims=" %%f in ('dir /b /a-d /o-d "%BACKUP_DIR%\req-????????-????.dump" 2^>nul') do del /q "%BACKUP_DIR%\%%f"
for /f "skip=14 delims=" %%f in ('dir /b /a-d /o-d "%BACKUP_DIR%\req-????????-????-files.tar.gz" 2^>nul') do del /q "%BACKUP_DIR%\%%f"

echo Backup done: %DUMP%, %FILES%
exit /b 0

:failed
del /q "%DUMP%.partial" "%FILES%.partial" "%COUNT%" 2>nul
echo Backup failed. 1>&2
exit /b 1

:notstorage
echo Backup stopped: %REQ_STORAGE_DIR% is not the attachment folder: it is missing, or has no imports folder, which the req server makes at every start. 1>&2
goto storagehint

:noblobs
echo Backup stopped: the database has %BLOBS% attachment files and %REQ_STORAGE_DIR% has none. 1>&2

:storagehint
echo Set REQ_STORAGE_DIR to the folder of req.storage.dir in config\application.yml. No backup file was written or deleted. 1>&2
exit /b 1
