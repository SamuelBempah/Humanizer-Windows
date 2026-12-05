@echo off
REM Builds Humanizer.exe (window) and humanizer-cli.exe (command line). Needs Python 3.10+ on THIS build PC only.
REM The finished exe files need nothing installed and no admin rights.
python -m venv .venv || goto :err
call .venv\Scripts\activate.bat
pip install -r requirements.txt pyinstaller || goto :err
pyinstaller --onefile --windowed --name Humanizer     --add-data "data;data" --noconfirm humanizer.py || goto :err
pyinstaller --onefile            --name humanizer-cli --add-data "data;data" --noconfirm humanizer.py || goto :err
echo.
echo Done:  dist\Humanizer.exe   dist\humanizer-cli.exe
exit /b 0
:err
echo BUILD FAILED
exit /b 1
