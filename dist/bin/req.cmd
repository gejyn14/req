@echo off
rem Starts the req server from the bundle folder (the parent of this bin folder), wherever it is called from.
rem Settings: config\application.yml; JVM options: config\jvm.options. Extra arguments go to the server.
rem This file stays ASCII: cmd.exe reads it in the console code page.
setlocal
cd /d "%~dp0.."
"runtime\bin\java.exe" @config\jvm.options -jar app\req.jar --spring.config.additional-location=file:config/ %*
exit /b %ERRORLEVEL%
