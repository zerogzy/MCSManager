@echo off

call npm install
call npm run preview-build

cd daemon
call npm install
echo Installing lib dependencies...
if exist lib ( goto lib-install ) else ( mkdir lib && goto lib-install )

:lib-install
echo Downloading file_zip_win32_x64.exe...
curl -L -o .\lib\file_zip_win32_x64.exe https://github.com/MCSManager/Zip-Tools/releases/download/v1.0.2/file_zip_win32_x64.exe
echo Downloading 7z_win32_x64.exe...
curl -L -o .\lib\7z_win32_x64.exe https://github.com/MCSManager/Zip-Tools/releases/download/v1.0.2/7z_win32_x64.exe
echo Downloading pty_win32_x64.exe...
curl -L -o .\lib\pty_win32_x64.exe https://github.com/MCSManager/PTY/releases/download/latest/pty_win32_x64.exe
echo Verifying pty_win32_x64.exe against ..\pty-sha256.txt...
set "PTY_WANT="
set "PTY_GOT="
for /f "usebackq tokens=1,2" %%a in ("..\pty-sha256.txt") do if "%%b"=="pty_win32_x64.exe" set "PTY_WANT=%%a"
for /f "skip=1 delims=" %%h in ('certutil -hashfile .\lib\pty_win32_x64.exe SHA256') do if not defined PTY_GOT set "PTY_GOT=%%h"
if not defined PTY_WANT goto pty-mismatch
if not defined PTY_GOT goto pty-mismatch
set "PTY_GOT=%PTY_GOT: =%"
echo expected %PTY_WANT%
echo got      %PTY_GOT%
if /i not "%PTY_GOT%"=="%PTY_WANT%" goto pty-mismatch
echo Downloading restic_win32_x64.exe...
node ..\scripts\fetch-restic.mjs --out .\lib --platform win32_x64
if errorlevel 1 goto restic-failed
goto cont

:restic-failed
echo The backup component (restic) could not be downloaded or verified. See the message above.
pause
exit /b 1

:pty-mismatch
echo pty_win32_x64.exe does not match pty-sha256.txt. Upstream PTY may have changed; see docs/maintenance/2026-12-small-fixes.md.
if exist .\lib\pty_win32_x64.exe del .\lib\pty_win32_x64.exe
pause
exit /b 1

:cont
cd ../panel
call npm install
cd ../frontend
call npm install
echo All dependencies installed! Use .\npm-dev-windows.bat to start the development environment.

pause