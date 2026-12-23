@echo off
setlocal
title Krishi-Drishti - Local Launcher

set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"
set "BACKEND_PORT=10000"
set "LOCAL_API_URL=http://127.0.0.1:%BACKEND_PORT%/api"

echo ============================================================
echo   Krishi-Drishti - One-Click Local Launcher
echo ============================================================
echo.

REM Clean up any stale or frozen listeners on ports 10000, 3000, 3001
for %%P in (10000 3000 3001) do (
    for /f "tokens=5" %%A in ('netstat -ano ^| findstr /R ":%%P .*LISTENING"') do (
        taskkill /F /T /PID %%A >nul 2>nul
    )
)

REM Resolve Python executable cleanly (backend\venv -> .venv -> system python)
set "PYTHON_EXE=python"
if exist "%ROOT_DIR%\backend\venv\Scripts\python.exe" set "PYTHON_EXE=%ROOT_DIR%\backend\venv\Scripts\python.exe"
if exist "%ROOT_DIR%\.venv\Scripts\python.exe" set "PYTHON_EXE=%ROOT_DIR%\.venv\Scripts\python.exe"

where "%PYTHON_EXE%" >nul 2>nul
if errorlevel 1 (
    if not exist "%PYTHON_EXE%" (
        echo [ERROR] Python was not found. Install Python 3.10+ or add it to PATH.
        pause
        exit /b 1
    )
)

where npm >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js / npm was not found in PATH.
    pause
    exit /b 1
)

REM Fast local dev defaults (overriding only CORS & eager TF warm-up unless set)
set "CORS_ORIGINS=*"
set "WARM_LOCAL_DISEASE_MODEL=false"

echo [1/3] Starting FastAPI Backend on http://127.0.0.1:%BACKEND_PORT% ...
start "Krishi-Drishti Backend (Port %BACKEND_PORT%)" /D "%ROOT_DIR%" cmd /k ""%PYTHON_EXE%" -m uvicorn backend.main:app --host 0.0.0.0 --port %BACKEND_PORT%"

echo       Waiting for backend to become ready...
for /L %%i in (1,1,20) do (
    curl.exe -s -f "http://127.0.0.1:%BACKEND_PORT%/health" >nul 2>nul
    if not errorlevel 1 goto :backend_ready
    timeout /t 1 /nobreak >nul
)
echo [WARN] Backend is still warming up; launching frontends anyway...

:backend_ready
set "VITE_API_URL=%LOCAL_API_URL%"

echo [2/3] Starting Main App Frontend on http://localhost:3000 ...
start "Krishi-Drishti App (Port 3000)" /D "%ROOT_DIR%" cmd /k "npm run dev"

echo       Waiting for frontend (http://127.0.0.1:3000) to respond...
for /L %%i in (1,1,15) do (
    curl.exe -s -f "http://127.0.0.1:3000/" >nul 2>nul
    if not errorlevel 1 goto :frontend_ready
    timeout /t 1 /nobreak >nul
)

:frontend_ready
if exist "%ROOT_DIR%\admin-dashboard\package.json" (
    echo [3/3] Starting Admin Dashboard on http://localhost:3001 ...
    start "Krishi-Drishti Admin (Port 3001)" /D "%ROOT_DIR%\admin-dashboard" cmd /k "npm run dev"
) else (
    echo [3/3] Skipping Admin Dashboard (admin-dashboard\package.json not found).
)

echo.
echo ============================================================
echo   Krishi-Drishti Local Stack Started!
echo ------------------------------------------------------------
echo   Main App:           http://localhost:3000
echo   Admin Dashboard:    http://localhost:3001
echo   FastAPI Backend:    http://127.0.0.1:%BACKEND_PORT%
echo   API Docs (Swagger): http://127.0.0.1:%BACKEND_PORT%/docs
echo   Local API Target:   %LOCAL_API_URL%
echo ------------------------------------------------------------
echo   Tip: Close the opened windows when finished.
echo ============================================================
echo.

start "" "http://localhost:3000"
pause
