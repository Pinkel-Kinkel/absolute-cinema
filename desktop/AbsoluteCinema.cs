using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace AbsoluteCinemaDesktop
{
    internal static class NativeMethods
    {
        public const int HWND_BROADCAST = 0xffff;
        public const int SW_RESTORE = 9;
        public const int ASFW_ANY = -1;
        public const int DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 = 19;
        public const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern uint RegisterWindowMessage(string lpString);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool AllowSetForegroundWindow(int dwProcessId);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("dwmapi.dll")]
        public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        public static void EnableDpiAwareness()
        {
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
                if (SetProcessDpiAwarenessContext(new IntPtr(-4)))
                {
                    return;
                }
            }
            catch
            {
            }

            try
            {
                SetProcessDPIAware();
            }
            catch
            {
            }
        }

        public static void EnableDarkTitleBar(IntPtr handle)
        {
            if (handle == IntPtr.Zero) return;
            try
            {
                int useDark = 1;
                int hr = DwmSetWindowAttribute(handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref useDark, sizeof(int));
                if (hr != 0)
                {
                    DwmSetWindowAttribute(handle, DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1, ref useDark, sizeof(int));
                }
            }
            catch
            {
            }
        }
    }

    internal static class Program
    {
        public const string AppUrl = "http://127.0.0.1:7171/";
        public const string PingUrl = "http://127.0.0.1:7171/api/ping";
        public static readonly Color BgColor = Color.FromArgb(7, 7, 11);

        private const string MutexName = "Local\\AbsoluteCinemaSingleInstance";
        private const string ShowMessageName = "AbsoluteCinema_BringToFront_Message";

        public static uint ShowWindowMessage;
        private static Process startedNodeProcess;
        private static readonly object stderrLock = new object();
        private static readonly StringBuilder startupStderr = new StringBuilder();
        private static volatile bool captureStartupStderr = true;

        [STAThread]
        private static void Main()
        {
            ShowWindowMessage = NativeMethods.RegisterWindowMessage(ShowMessageName);

            bool createdNew;
            using (Mutex singleInstanceMutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    if (ShowWindowMessage != 0)
                    {
                        try { NativeMethods.AllowSetForegroundWindow(NativeMethods.ASFW_ANY); } catch { }
                        NativeMethods.PostMessage(new IntPtr(NativeMethods.HWND_BROADCAST), ShowWindowMessage, IntPtr.Zero, IntPtr.Zero);
                    }
                    return;
                }

                NativeMethods.EnableDpiAwareness();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                string projectRoot = FindProjectRoot();
                if (projectRoot == null)
                {
                    MessageBox.Show(
                        "Could not locate server\\server.mjs above " + AppDomain.CurrentDomain.BaseDirectory,
                        "Absolute Cinema",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                    return;
                }

                Icon appIcon = LoadAppIcon(projectRoot);
                AppDomain.CurrentDomain.ProcessExit += OnProcessExit;

                try
                {
                    if (!PingServer(450))
                    {
                        string nodePath = FindNodeExecutable(projectRoot);
                        if (nodePath == null)
                        {
                            MessageBox.Show(
                                "Node.js (node.exe) was not found. Install Node.js or bundle it at desktop\\node\\node.exe.",
                                "Absolute Cinema",
                                MessageBoxButtons.OK,
                                MessageBoxIcon.Error);
                            return;
                        }

                        string startErr;
                        if (!StartServer(nodePath, projectRoot, out startErr))
                        {
                            MessageBox.Show(
                                "Failed to start Absolute Cinema server:\r\n" + startErr,
                                "Absolute Cinema",
                                MessageBoxButtons.OK,
                                MessageBoxIcon.Error);
                            return;
                        }

                        using (SplashForm splash = new SplashForm(appIcon))
                        {
                            DialogResult res = splash.ShowDialog();
                            if (res != DialogResult.OK)
                            {
                                if (res == DialogResult.Abort && !string.IsNullOrEmpty(splash.ErrorMessage))
                                {
                                    MessageBox.Show(
                                        splash.ErrorMessage,
                                        "Absolute Cinema",
                                        MessageBoxButtons.OK,
                                        MessageBoxIcon.Error);
                                }
                                StopStartedServer();
                                return;
                            }
                        }
                    }

                    captureStartupStderr = false;

                    using (MainForm mainForm = new MainForm(appIcon))
                    {
                        Application.Run(mainForm);
                    }
                }
                finally
                {
                    StopStartedServer();
                    if (appIcon != null)
                    {
                        try { appIcon.Dispose(); } catch { }
                    }
                    GC.KeepAlive(singleInstanceMutex);
                }
            }
        }

        private static void OnProcessExit(object sender, EventArgs e)
        {
            StopStartedServer();
        }

        public static string GetAppDataDir()
        {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string dir = Path.Combine(local, "Absolute Cinema");
            // the app's WebView profile used to live under the old project name: move it once
            string old = Path.Combine(local, "Marquee");
            try { if (!Directory.Exists(dir) && Directory.Exists(old)) Directory.Move(old, dir); } catch (Exception) { }
            return dir;
        }

        public static Icon LoadAppIcon(string projectRoot)
        {
            try
            {
                string iconPath = Path.Combine(projectRoot, "tools", "absolute-cinema.ico");
                if (File.Exists(iconPath))
                {
                    return new Icon(iconPath);
                }
            }
            catch
            {
            }

            try
            {
                return Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch
            {
                return null;
            }
        }

        public static string FindProjectRoot()
        {
            try
            {
                string exeDir = Path.GetDirectoryName(Application.ExecutablePath);
                if (string.IsNullOrEmpty(exeDir))
                {
                    exeDir = AppDomain.CurrentDomain.BaseDirectory;
                }
                DirectoryInfo dir = new DirectoryInfo(exeDir);
                while (dir != null)
                {
                    string candidate = Path.Combine(dir.FullName, "server", "server.mjs");
                    if (File.Exists(candidate))
                    {
                        return dir.FullName;
                    }
                    dir = dir.Parent;
                }
            }
            catch
            {
            }
            return null;
        }

        public static string FindNodeExecutable(string projectRoot)
        {
            // 1. Bundled node.exe under desktop\node\node.exe
            string bundled = Path.Combine(projectRoot, "desktop", "node", "node.exe");
            if (File.Exists(bundled))
            {
                return bundled;
            }

            // 2. Search PATH
            string pathEnv = Environment.GetEnvironmentVariable("PATH");
            if (!string.IsNullOrEmpty(pathEnv))
            {
                string[] parts = pathEnv.Split(new char[] { ';' }, StringSplitOptions.RemoveEmptyEntries);
                for (int i = 0; i < parts.Length; i++)
                {
                    string entry = parts[i].Trim().Trim('"');
                    if (string.IsNullOrEmpty(entry)) continue;
                    try
                    {
                        string candidate = Path.Combine(entry, "node.exe");
                        if (File.Exists(candidate))
                        {
                            return candidate;
                        }
                    }
                    catch
                    {
                    }
                }
            }

            // 3. Default Windows installer location
            const string defaultNode = @"C:\Program Files\nodejs\node.exe";
            if (File.Exists(defaultNode))
            {
                return defaultNode;
            }

            const string defaultNodeX86 = @"C:\Program Files (x86)\nodejs\node.exe";
            if (File.Exists(defaultNodeX86))
            {
                return defaultNodeX86;
            }

            return null;
        }

        public static bool PingServer(int timeoutMs)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(PingUrl);
                req.Method = "GET";
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                req.Proxy = null;
                req.KeepAlive = false;

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    if (resp.StatusCode != HttpStatusCode.OK)
                    {
                        return false;
                    }
                    using (Stream stream = resp.GetResponseStream())
                    {
                        if (stream == null) return false;
                        using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                        {
                            string body = reader.ReadToEnd();
                            return body != null && body.IndexOf("absolute-cinema", StringComparison.OrdinalIgnoreCase) >= 0;
                        }
                    }
                }
            }
            catch
            {
                return false;
            }
        }

        public static bool StartServer(string nodePath, string projectRoot, out string error)
        {
            error = null;
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = nodePath;
                psi.Arguments = "server/server.mjs";
                psi.WorkingDirectory = projectRoot;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.EnvironmentVariables["PORT"] = "7171";
                // the downloadable build ships its own ffmpeg next to the app (desktopfmpeg)
                string bundledFfmpeg = Path.Combine(projectRoot, "desktop", "ffmpeg", "ffmpeg.exe");
                if (File.Exists(bundledFfmpeg))
                {
                    psi.EnvironmentVariables["FFMPEG_PATH"] = bundledFfmpeg;
                    psi.EnvironmentVariables["FFPROBE_PATH"] = Path.Combine(projectRoot, "desktop", "ffmpeg", "ffprobe.exe");
                }

                Process proc = new Process();
                proc.StartInfo = psi;
                proc.OutputDataReceived += OnServerOutput;
                proc.ErrorDataReceived += OnServerError;

                if (!proc.Start())
                {
                    proc.Dispose();
                    error = "Process.Start returned false.";
                    return false;
                }

                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                startedNodeProcess = proc;
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        private static void OnServerOutput(object sender, DataReceivedEventArgs e)
        {
            // Drain stdout continuously so the child pipe buffer never blocks.
        }

        private static void OnServerError(object sender, DataReceivedEventArgs e)
        {
            if (!captureStartupStderr || string.IsNullOrEmpty(e.Data)) return;
            lock (stderrLock)
            {
                if (startupStderr.Length < 4000)
                {
                    if (startupStderr.Length > 0) startupStderr.AppendLine();
                    startupStderr.Append(e.Data);
                }
            }
        }

        public static bool HasStartedServerExited(out int exitCode)
        {
            exitCode = 0;
            Process proc = startedNodeProcess;
            if (proc == null) return false;
            try
            {
                if (proc.HasExited)
                {
                    exitCode = proc.ExitCode;
                    return true;
                }
            }
            catch
            {
            }
            return false;
        }

        public static string GetStartupStderr()
        {
            lock (stderrLock)
            {
                return startupStderr.ToString().Trim();
            }
        }

        public static void StopStartedServer()
        {
            Process proc = Interlocked.Exchange(ref startedNodeProcess, null);
            if (proc == null) return;
            try
            {
                if (!proc.HasExited)
                {
                    proc.Kill();
                    proc.WaitForExit(2000);
                }
            }
            catch
            {
            }
            try
            {
                proc.Dispose();
            }
            catch
            {
            }
        }
    }

    internal sealed class SplashForm : Form
    {
        private const int WaitTimeoutMs = 20000;
        private readonly CancellationTokenSource cts = new CancellationTokenSource();
        private readonly Font splashFont;
        private readonly Icon ownedIcon;

        public string ErrorMessage { get; private set; }

        public SplashForm(Icon appIcon)
        {
            this.Text = "Absolute Cinema";
            this.FormBorderStyle = FormBorderStyle.None;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.Size = new Size(300, 128);
            this.BackColor = Program.BgColor;
            this.ForeColor = Color.FromArgb(242, 242, 247);
            this.ShowInTaskbar = true;
            this.DoubleBuffered = true;
            if (appIcon != null)
            {
                try
                {
                    ownedIcon = (Icon)appIcon.Clone();
                    this.Icon = ownedIcon;
                }
                catch
                {
                }
            }

            splashFont = new Font("Segoe UI", 18f, FontStyle.Regular);
            Label title = new Label();
            title.Text = "Absolute Cinema\u2026";
            title.Dock = DockStyle.Fill;
            title.TextAlign = ContentAlignment.MiddleCenter;
            title.Font = splashFont;
            title.ForeColor = Color.FromArgb(242, 242, 247);
            title.BackColor = Program.BgColor;
            this.Controls.Add(title);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (Pen borderPen = new Pen(Color.FromArgb(38, 38, 52), 1f))
            {
                e.Graphics.DrawRectangle(borderPen, 0, 0, this.ClientSize.Width - 1, this.ClientSize.Height - 1);
            }
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            WaitForServerAsync();
        }

        private async void WaitForServerAsync()
        {
            Stopwatch sw = Stopwatch.StartNew();
            try
            {
                while (sw.ElapsedMilliseconds < WaitTimeoutMs && !cts.IsCancellationRequested)
                {
                    bool ok = await Task.Run(() => Program.PingServer(1000));
                    if (cts.IsCancellationRequested) return;

                    if (ok)
                    {
                        this.DialogResult = DialogResult.OK;
                        this.Close();
                        return;
                    }

                    int exitCode;
                    if (Program.HasStartedServerExited(out exitCode))
                    {
                        string err = Program.GetStartupStderr();
                        this.ErrorMessage = string.IsNullOrEmpty(err)
                            ? string.Format(CultureInfo.InvariantCulture, "Absolute Cinema server exited unexpectedly (code {0}).", exitCode)
                            : string.Format(CultureInfo.InvariantCulture, "Absolute Cinema server exited (code {0}):\r\n{1}", exitCode, err);
                        this.DialogResult = DialogResult.Abort;
                        this.Close();
                        return;
                    }

                    try
                    {
                        await Task.Delay(200, cts.Token);
                    }
                    catch (TaskCanceledException)
                    {
                        return;
                    }
                }

                if (!cts.IsCancellationRequested)
                {
                    string err = Program.GetStartupStderr();
                    this.ErrorMessage = string.IsNullOrEmpty(err)
                        ? "Absolute Cinema server did not respond within 20 seconds."
                        : "Absolute Cinema server did not respond within 20 seconds.\r\n\r\n" + err;
                    this.DialogResult = DialogResult.Abort;
                    this.Close();
                }
            }
            catch (Exception ex)
            {
                if (!cts.IsCancellationRequested && !this.IsDisposed)
                {
                    this.ErrorMessage = ex.Message;
                    this.DialogResult = DialogResult.Abort;
                    this.Close();
                }
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (Program.ShowWindowMessage != 0 && (uint)m.Msg == Program.ShowWindowMessage)
            {
                this.Activate();
                NativeMethods.SetForegroundWindow(this.Handle);
                return;
            }
            base.WndProc(ref m);
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            cts.Cancel();
            base.OnFormClosing(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                cts.Dispose();
                if (splashFont != null) splashFont.Dispose();
                if (ownedIcon != null) ownedIcon.Dispose();
            }
            base.Dispose(disposing);
        }
    }

    internal sealed class MainForm : Form
    {
        private readonly string windowIniPath;
        private readonly bool devMode;

        private WebView2 webView;
        private bool isFullscreen;
        private bool userFullscreen;
        private bool domFullscreen;
        private FormWindowState preFullscreenState = FormWindowState.Normal;
        private Rectangle preFullscreenBounds;
        private Rectangle normalBounds;
        private bool lastMaximized;
        private bool boundsLoaded;

        public MainForm(Icon appIcon)
        {
            this.windowIniPath = Path.Combine(Program.GetAppDataDir(), "window.ini");
            this.devMode = string.Equals(Environment.GetEnvironmentVariable("AC_DEV"), "1", StringComparison.Ordinal);

            this.Text = "Absolute Cinema";
            this.BackColor = Program.BgColor;
            this.MinimumSize = new Size(800, 520);
            this.KeyPreview = true;
            if (appIcon != null)
            {
                this.Icon = appIcon;
            }

            RestoreWindowBounds();

            webView = new WebView2();
            webView.Dock = DockStyle.Fill;
            webView.DefaultBackgroundColor = Program.BgColor;
            webView.KeyDown += OnWebViewKeyDown;
            this.Controls.Add(webView);

            this.KeyDown += OnFormKeyDown;
            this.Move += OnBoundsChanged;
            this.Resize += OnBoundsChanged;
            this.ResizeEnd += OnBoundsChanged;
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            NativeMethods.EnableDarkTitleBar(this.Handle);
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            boundsLoaded = true;
            if (this.WindowState == FormWindowState.Normal && !isFullscreen)
            {
                normalBounds = this.Bounds;
            }
            InitWebViewAsync();
        }

        private async void InitWebViewAsync()
        {
            try
            {
                string userDataDir = Path.Combine(Program.GetAppDataDir(), "WebView2");
                Directory.CreateDirectory(userDataDir);

                CoreWebView2EnvironmentOptions options = new CoreWebView2EnvironmentOptions();
                options.AdditionalBrowserArguments = "--autoplay-policy=no-user-gesture-required";

                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, userDataDir, options);
                if (this.IsDisposed || webView == null || webView.IsDisposed) return;

                await webView.EnsureCoreWebView2Async(env);
                if (this.IsDisposed || webView == null || webView.IsDisposed || webView.CoreWebView2 == null) return;

                CoreWebView2 core = webView.CoreWebView2;
                core.Settings.AreDefaultContextMenusEnabled = true;
                core.Settings.AreDevToolsEnabled = devMode;
                core.Settings.IsStatusBarEnabled = false;

                core.DocumentTitleChanged += OnDocumentTitleChanged;
                core.ContainsFullScreenElementChanged += OnContainsFullScreenElementChanged;
                core.NewWindowRequested += OnNewWindowRequested;
                core.NavigationStarting += OnNavigationStarting;
                core.DownloadStarting += OnDownloadStarting;
                core.NavigationCompleted += OnNavigationCompleted;

                core.Navigate(Program.AppUrl);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                MessageBox.Show(
                    "Microsoft Edge WebView2 Runtime is required to run Absolute Cinema.",
                    "Absolute Cinema",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                this.Close();
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Failed to initialize WebView2:\r\n" + ex.Message,
                    "Absolute Cinema",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                this.Close();
            }
        }

        // The page can load a moment before the local server answers (or the server restarts): instead of
        // leaving Edge's "can't reach this page", wait for the server and load the app again.
        private int failedLoads;
        private async void OnNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            if (e.IsSuccess) { failedLoads = 0; return; }
            if (webView == null || webView.CoreWebView2 == null || failedLoads >= 30) return;
            failedLoads++;
            await Task.Run(() => { for (int i = 0; i < 20 && !Program.PingServer(1000); i++) System.Threading.Thread.Sleep(500); });
            if (this.IsDisposed || webView == null || webView.CoreWebView2 == null) return;
            webView.CoreWebView2.Navigate(Program.AppUrl);
        }

        private void OnDocumentTitleChanged(object sender, object e)
        {
            if (webView == null || webView.CoreWebView2 == null) return;
            string title = webView.CoreWebView2.DocumentTitle;
            this.Text = string.IsNullOrWhiteSpace(title) ? "Absolute Cinema" : title;
        }

        private void OnContainsFullScreenElementChanged(object sender, object e)
        {
            if (webView == null || webView.CoreWebView2 == null) return;
            domFullscreen = webView.CoreWebView2.ContainsFullScreenElement;
            ApplyFullscreen();
        }

        private void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            // The Google sign-in popup must stay inside WebView2 so it can hand the result back to the app
            // (window.opener); in the outside browser it is stuck on a blank page.
            if (IsSignInPopup(e.Uri)) return;
            e.Handled = true;
            if (!string.IsNullOrEmpty(e.Uri))
            {
                OpenExternalUrl(e.Uri);
            }
        }

        private static bool IsSignInPopup(string rawUrl)
        {
            Uri uri;
            if (string.IsNullOrEmpty(rawUrl) || !Uri.TryCreate(rawUrl, UriKind.Absolute, out uri)) return false;
            string host = uri.Host.ToLowerInvariant();
            return uri.Scheme == "https" && (host == "absolute-cinema-5f783.firebaseapp.com" || host == "accounts.google.com");
        }

        private void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (string.IsNullOrEmpty(e.Uri)) return;

            Uri uri;
            if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out uri)) return;

            string scheme = uri.Scheme.ToLowerInvariant();
            if (scheme != "http" && scheme != "https") return;

            if (!string.Equals(uri.Host, "127.0.0.1", StringComparison.OrdinalIgnoreCase))
            {
                e.Cancel = true;
                OpenExternalUrl(uri.AbsoluteUri);
            }
        }

        private void OnDownloadStarting(object sender, CoreWebView2DownloadStartingEventArgs e)
        {
            e.Cancel = true;
            e.Handled = true;
        }

        private static void OpenExternalUrl(string rawUrl)
        {
            try
            {
                Uri uri;
                if (!Uri.TryCreate(rawUrl, UriKind.Absolute, out uri)) return;
                string scheme = uri.Scheme.ToLowerInvariant();
                if (scheme != "http" && scheme != "https") return;

                ProcessStartInfo psi = new ProcessStartInfo(uri.AbsoluteUri);
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch
            {
            }
        }

        private void OnWebViewKeyDown(object sender, KeyEventArgs e)
        {
            HandleShortcutKey(e);
        }

        private void OnFormKeyDown(object sender, KeyEventArgs e)
        {
            HandleShortcutKey(e);
        }

        private void HandleShortcutKey(KeyEventArgs e)
        {
            if (e.Handled) return;

            if (e.KeyCode == Keys.F11 && e.Modifiers == Keys.None)
            {
                if (domFullscreen)
                {
                    userFullscreen = false;
                    ExitDomFullscreen();
                }
                else
                {
                    userFullscreen = !userFullscreen;
                    ApplyFullscreen();
                }
                e.Handled = true;
                e.SuppressKeyPress = true;
            }
            else if (e.KeyCode == Keys.Escape && e.Modifiers == Keys.None)
            {
                if (userFullscreen && !domFullscreen)
                {
                    userFullscreen = false;
                    ApplyFullscreen();
                    e.Handled = true;
                    e.SuppressKeyPress = true;
                }
            }
        }

        private void ExitDomFullscreen()
        {
            try
            {
                if (webView != null && webView.CoreWebView2 != null)
                {
                    webView.CoreWebView2.ExecuteScriptAsync("if(document.fullscreenElement){document.exitFullscreen().catch(function(){});}");
                }
            }
            catch
            {
            }
        }

        private void ApplyFullscreen()
        {
            bool wantFullscreen = userFullscreen || domFullscreen;
            if (wantFullscreen == isFullscreen) return;

            if (wantFullscreen)
            {
                preFullscreenState = (this.WindowState == FormWindowState.Maximized)
                    ? FormWindowState.Maximized
                    : FormWindowState.Normal;
                if (this.WindowState == FormWindowState.Normal)
                {
                    preFullscreenBounds = this.Bounds;
                    normalBounds = this.Bounds;
                }
                else
                {
                    preFullscreenBounds = normalBounds;
                }

                isFullscreen = true;
                this.SuspendLayout();
                this.FormBorderStyle = FormBorderStyle.None;
                if (this.WindowState == FormWindowState.Maximized)
                {
                    this.WindowState = FormWindowState.Normal;
                }
                this.Bounds = Screen.FromControl(this).Bounds;
                this.WindowState = FormWindowState.Maximized;
                this.ResumeLayout(true);
            }
            else
            {
                isFullscreen = false;
                this.SuspendLayout();
                this.WindowState = FormWindowState.Normal;
                this.FormBorderStyle = FormBorderStyle.Sizable;
                if (preFullscreenBounds.Width >= 400 && preFullscreenBounds.Height >= 300)
                {
                    this.Bounds = preFullscreenBounds;
                }
                if (preFullscreenState == FormWindowState.Maximized)
                {
                    this.WindowState = FormWindowState.Maximized;
                }
                this.ResumeLayout(true);
            }
        }

        private void OnBoundsChanged(object sender, EventArgs e)
        {
            if (!boundsLoaded || isFullscreen) return;

            if (this.WindowState == FormWindowState.Normal)
            {
                if (this.Width >= 400 && this.Height >= 300)
                {
                    normalBounds = this.Bounds;
                }
                lastMaximized = false;
            }
            else if (this.WindowState == FormWindowState.Maximized)
            {
                lastMaximized = true;
            }
        }

        private void RestoreWindowBounds()
        {
            Rectangle work = Screen.PrimaryScreen.WorkingArea;
            int defaultW = Math.Min(1280, Math.Max(800, work.Width - 80));
            int defaultH = Math.Min(800, Math.Max(520, work.Height - 80));
            normalBounds = new Rectangle(
                work.Left + (work.Width - defaultW) / 2,
                work.Top + (work.Height - defaultH) / 2,
                defaultW,
                defaultH);

            bool hasX = false, hasY = false, hasW = false, hasH = false;
            int x = normalBounds.X;
            int y = normalBounds.Y;
            int w = normalBounds.Width;
            int h = normalBounds.Height;
            bool max = false;

            if (File.Exists(windowIniPath))
            {
                try
                {
                    string[] lines = File.ReadAllLines(windowIniPath, Encoding.UTF8);
                    for (int i = 0; i < lines.Length; i++)
                    {
                        string line = lines[i].Trim();
                        if (line.Length == 0 || line[0] == '#' || line[0] == ';' || line[0] == '[') continue;
                        int eq = line.IndexOf('=');
                        if (eq <= 0) continue;
                        string key = line.Substring(0, eq).Trim().ToLowerInvariant();
                        string val = line.Substring(eq + 1).Trim();
                        int n;
                        if (key == "x" && int.TryParse(val, NumberStyles.Integer, CultureInfo.InvariantCulture, out n)) { x = n; hasX = true; }
                        else if (key == "y" && int.TryParse(val, NumberStyles.Integer, CultureInfo.InvariantCulture, out n)) { y = n; hasY = true; }
                        else if (key == "width" && int.TryParse(val, NumberStyles.Integer, CultureInfo.InvariantCulture, out n)) { w = n; hasW = true; }
                        else if (key == "height" && int.TryParse(val, NumberStyles.Integer, CultureInfo.InvariantCulture, out n)) { h = n; hasH = true; }
                        else if (key == "maximized")
                        {
                            max = (val == "1" || string.Equals(val, "true", StringComparison.OrdinalIgnoreCase));
                        }
                    }
                }
                catch
                {
                }
            }

            if (hasX && hasY && hasW && hasH && w >= 600 && h >= 400)
            {
                Rectangle candidate = new Rectangle(x, y, w, h);
                if (IsVisibleOnAnyScreen(candidate))
                {
                    // keep the whole title bar (and its buttons) on the screen it belongs to
                    Rectangle area = Screen.FromRectangle(candidate).WorkingArea;
                    int cw = Math.Min(candidate.Width, area.Width), ch = Math.Min(candidate.Height, area.Height);
                    int cx = Math.Max(area.Left, Math.Min(candidate.X, area.Right - cw));
                    int cy = Math.Max(area.Top, Math.Min(candidate.Y, area.Bottom - ch));
                    candidate = new Rectangle(cx, cy, cw, ch);
                    normalBounds = candidate;
                    this.StartPosition = FormStartPosition.Manual;
                    this.Bounds = candidate;
                }
                else
                {
                    this.StartPosition = FormStartPosition.CenterScreen;
                    this.Size = new Size(Math.Min(w, work.Width), Math.Min(h, work.Height));
                }
            }
            else
            {
                this.StartPosition = FormStartPosition.CenterScreen;
                this.Size = new Size(defaultW, defaultH);
            }

            lastMaximized = max;
            if (max)
            {
                this.WindowState = FormWindowState.Maximized;
            }
        }

        private static bool IsVisibleOnAnyScreen(Rectangle rect)
        {
            Screen[] screens = Screen.AllScreens;
            for (int i = 0; i < screens.Length; i++)
            {
                Rectangle inter = Rectangle.Intersect(screens[i].WorkingArea, rect);
                if (inter.Width >= 100 && inter.Height >= 60)
                {
                    return true;
                }
            }
            return false;
        }

        private void SaveWindowBounds()
        {
            try
            {
                Rectangle rect = normalBounds;
                bool max;

                if (isFullscreen)
                {
                    max = (preFullscreenState == FormWindowState.Maximized);
                    if (preFullscreenBounds.Width >= 400 && preFullscreenBounds.Height >= 300)
                    {
                        rect = preFullscreenBounds;
                    }
                }
                else if (this.WindowState == FormWindowState.Normal)
                {
                    rect = this.Bounds;
                    max = false;
                }
                else if (this.WindowState == FormWindowState.Maximized)
                {
                    if (this.RestoreBounds.Width >= 400 && this.RestoreBounds.Height >= 300)
                    {
                        rect = this.RestoreBounds;
                    }
                    max = true;
                }
                else
                {
                    // Minimized: keep last non-minimized state and normal bounds.
                    max = lastMaximized;
                }

                string dir = Path.GetDirectoryName(windowIniPath);
                if (!string.IsNullOrEmpty(dir))
                {
                    Directory.CreateDirectory(dir);
                }

                StringBuilder sb = new StringBuilder();
                sb.AppendLine("x=" + rect.X.ToString(CultureInfo.InvariantCulture));
                sb.AppendLine("y=" + rect.Y.ToString(CultureInfo.InvariantCulture));
                sb.AppendLine("width=" + rect.Width.ToString(CultureInfo.InvariantCulture));
                sb.AppendLine("height=" + rect.Height.ToString(CultureInfo.InvariantCulture));
                sb.AppendLine("maximized=" + (max ? "1" : "0"));

                File.WriteAllText(windowIniPath, sb.ToString(), Encoding.UTF8);
            }
            catch
            {
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (Program.ShowWindowMessage != 0 && (uint)m.Msg == Program.ShowWindowMessage)
            {
                BringToFrontAndRestore();
                return;
            }
            base.WndProc(ref m);
        }

        private void BringToFrontAndRestore()
        {
            try
            {
                if (this.WindowState == FormWindowState.Minimized || NativeMethods.IsIconic(this.Handle))
                {
                    NativeMethods.ShowWindow(this.Handle, NativeMethods.SW_RESTORE);
                }
                if (!this.Visible)
                {
                    this.Show();
                }
                this.Activate();
                NativeMethods.SetForegroundWindow(this.Handle);
                if (!this.TopMost)
                {
                    this.TopMost = true;
                    this.TopMost = false;
                }
            }
            catch
            {
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            SaveWindowBounds();
            base.OnFormClosing(e);
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            if (webView != null)
            {
                try { webView.Dispose(); } catch { }
                webView = null;
            }
            Program.StopStartedServer();
            base.OnFormClosed(e);
        }
    }
}
