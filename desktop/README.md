# Absolute Cinema — אפליקציית Windows (WebView2)

מעטפת Windows קלה ב-C# (WinForms + Microsoft Edge WebView2), ללא Electron.
מפעילה ברקע את שרת ה-Node המקומי (`server/server.mjs`) אם הוא לא רץ כבר, ופותחת את `http://127.0.0.1:7171/` בחלון אפליקציה ייעודי עם פענוח וידאו/שמע של Edge.

## דרישות
- Windows 10/11 (64-bit) עם Microsoft Edge WebView2 Runtime (מותקן כברירת מחדל ב-Windows).
- Node.js זמין ב-`desktop\node\node.exe`, ב-`PATH`, או ב-`C:\Program Files\nodejs\node.exe`.
- קבצי WebView2 DLL כבר נמצאים ב-`desktop\bin\`.

## בנייה
הריצו משורש הפרויקט או מתוך `desktop\`:
```cmd
desktop\build.cmd
```
הפקודה מקמפלת את `desktop\AbsoluteCinema.cs` עם `csc.exe` המובנה של Windows ויוצרת את `desktop\bin\AbsoluteCinema.exe`.

## הרצה וקיצור דרך
- הרצה ישירה: `desktop\bin\AbsoluteCinema.exe`
- יצירת קיצור דרך בשולחן העבודה:
  ```powershell
  powershell -ExecutionPolicy Bypass -File tools\make-shortcut.ps1
  ```
- קיצורי מקשים: `F11` למסך מלא, `Esc` ליציאה ממסך מלא.
- מצב פיתוח (DevTools): הפעילו עם משתנה הסביבה `AC_DEV=1`.

## נתונים מקומיים
- פרופיל WebView2: `%LOCALAPPDATA%\Absolute Cinema\WebView2`
- מיקום וגודל חלון: `%LOCALAPPDATA%\Absolute Cinema\window.ini`
