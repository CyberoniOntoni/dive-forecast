@echo off
rem One-time setup on Windows: a private Python environment with NumPy, Pillow and (if an NVIDIA GPU is present) CuPy.
cd /d "%~dp0"
where py >nul 2>nul && (set PY=py -3) || (set PY=python)
%PY% -m venv .venv || goto :fail
call .venv\Scripts\activate.bat
python -m pip install --upgrade pip
python -m pip install -r requirements.txt || goto :fail
where nvidia-smi >nul 2>nul && (
  echo NVIDIA GPU found, installing CuPy for CUDA 12
  python -m pip install -r requirements-gpu.txt || echo CuPy did not install; the tool will run on the CPU instead.
)
python -c "from flowsim.xp import device_name; print('flowsim will run on:', device_name())"
echo Setup done.
exit /b 0
:fail
echo Setup failed. Python 3.10 or newer is needed: https://www.python.org/downloads/
exit /b 1
