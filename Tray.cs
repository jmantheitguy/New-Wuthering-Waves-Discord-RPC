using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        bool showPreview = !args.Contains("--startup");
        string path = Path.GetFullPath(Application.ExecutablePath);
        string identity;
        using (var sha = SHA256.Create())
            identity = Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(path.ToUpperInvariant())));
        string exitName = @"Local\WuWaPresence.Exit." + identity.Replace('/', '_').Replace('+', '-');
        using (var exit = new EventWaitHandle(false, EventResetMode.AutoReset, exitName))
        using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\WuWaPresence.Show"))
        using (var instance = new Mutex(false, @"Local\WuWaPresence.Tray"))
        {
            if (args.Contains("--shutdown-for-setup")) return StopInstalledCopy(path, exit);
            bool acquired;
            try { acquired = instance.WaitOne(0); }
            catch (AbandonedMutexException) { acquired = true; }
            if (!acquired)
            {
                if (showPreview) show.Set();
                return 0;
            }
            try
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (var tray = new PresenceTray(show, exit, showPreview))
                    Application.Run(tray);
            }
            catch (Exception error)
            {
                MessageBox.Show(error.Message, "WuWa Presence", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            finally { instance.ReleaseMutex(); }
        }
        return 0;
    }

    private static int StopInstalledCopy(string path, EventWaitHandle exit)
    {
        int self = Process.GetCurrentProcess().Id;
        foreach (var candidate in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(path)))
        {
            using (candidate)
            {
                if (candidate.Id == self) continue;
                string file;
                try { file = candidate.MainModule.FileName; }
                catch (InvalidOperationException) { continue; }
                catch (System.ComponentModel.Win32Exception) { continue; }
                if (!String.Equals(path, file, StringComparison.OrdinalIgnoreCase)) continue;
                exit.Set();
                if (!candidate.WaitForExit(8000)) return 1;
            }
        }
        return 0;
    }
}

internal sealed class TrayPreferences
{
    public bool Paused { get; set; }
    public bool Spoilers { get; set; }
}

internal sealed class ActivitySnapshot
{
    public string connection { get; set; }
    public bool spoilers { get; set; }
    public string details { get; set; }
    public string state { get; set; }
    public string gameVersion { get; set; }
    public string mapRevision { get; set; }
    public string areaId { get; set; }
    public string instanceId { get; set; }
    public string mapId { get; set; }
    public string error { get; set; }
}

internal sealed class ApplicationUpdate
{
    public string version { get; set; }
    public string installer { get; set; }
}

internal sealed class PresenceTray : ApplicationContext
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string RunValue = "WuWaPresence";
    private readonly string folder = AppDomain.CurrentDomain.BaseDirectory;
    private readonly string settingsFolder;
    private readonly string settingsPath;
    private readonly EventWaitHandle show;
    private readonly EventWaitHandle exit;
    private readonly ConcurrentQueue<ActivitySnapshot> snapshots = new ConcurrentQueue<ActivitySnapshot>();
    private readonly ConcurrentQueue<ApplicationUpdate> updates = new ConcurrentQueue<ApplicationUpdate>();
    private readonly ConcurrentQueue<string> errors = new ConcurrentQueue<string>();
    private readonly System.Windows.Forms.Timer timer;
    private readonly NotifyIcon icon;
    private readonly Icon artwork;
    private readonly ContextMenuStrip menu;
    private readonly ToolStripMenuItem pauseItem;
    private readonly ToolStripMenuItem spoilerItem;
    private readonly ToolStripMenuItem startupItem;
    private readonly TrayPreferences preferences;
    private ActivitySnapshot snapshot = new ActivitySnapshot { connection = "Starting" };
    private string lastError;
    private Process worker;
    private Form preview;
    private Label connection;
    private TextBox activityText;
    private bool showOnNextTick;
    private bool updateStarted;

    public PresenceTray(EventWaitHandle show, EventWaitHandle exit, bool showPreview)
    {
        this.show = show;
        this.exit = exit;
        showOnNextTick = showPreview;
#if INSTALLED
        settingsFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WuWaPresence");
        Directory.CreateDirectory(settingsFolder);
#else
        settingsFolder = folder;
#endif
        settingsPath = Path.Combine(settingsFolder, "tray-settings.json");
        preferences = LoadPreferences();
        artwork = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? (Icon)SystemIcons.Application.Clone();
        menu = new ContextMenuStrip();
        menu.Items.Add("Activity preview", null, (sender, args) => ShowPreview());
        pauseItem = new ToolStripMenuItem();
        pauseItem.Click += (sender, args) => TogglePause();
        menu.Items.Add(pauseItem);
        spoilerItem = new ToolStripMenuItem("Spoiler mode");
        spoilerItem.Click += (sender, args) => ToggleSpoilers();
        menu.Items.Add(spoilerItem);
        startupItem = new ToolStripMenuItem("Start with Windows");
        startupItem.Click += (sender, args) => ToggleStartup();
        menu.Items.Add(startupItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Copy diagnostics", null, (sender, args) => CopyDiagnostics());
        menu.Items.Add("Quit", null, (sender, args) => ExitThread());
        menu.Opening += (sender, args) => UpdateMenu();
        icon = new NotifyIcon { Icon = artwork, Text = "WuWa Presence", ContextMenuStrip = menu, Visible = true };
        icon.MouseClick += (sender, args) =>
        {
            if (args.Button == MouseButtons.Left) ShowPreview();
        };
        StartWorker();
        timer = new System.Windows.Forms.Timer { Interval = 250 };
        timer.Tick += (sender, args) => UpdateTray();
        timer.Start();
    }

    private TrayPreferences LoadPreferences()
    {
        try
        {
            if (File.Exists(settingsPath))
                return new JavaScriptSerializer().Deserialize<TrayPreferences>(File.ReadAllText(settingsPath)) ?? new TrayPreferences();
        }
        catch (Exception error) { lastError = error.Message; }
        return new TrayPreferences();
    }

    private void SavePreferences()
    {
        string temp = settingsPath + ".tmp";
        try
        {
            File.WriteAllText(temp, new JavaScriptSerializer().Serialize(preferences), new UTF8Encoding(false));
            if (File.Exists(settingsPath)) File.Replace(temp, settingsPath, null);
            else File.Move(temp, settingsPath);
        }
        catch (Exception error) { Notify("Could not save the tray settings. " + error.Message); }
    }

    private void StartWorker()
    {
        string bundledNode = Path.Combine(folder, "runtime", "node.exe");
        var start = new ProcessStartInfo
        {
#if INSTALLED
            FileName = bundledNode,
#else
            FileName = File.Exists(bundledNode) ? bundledNode : "node.exe",
#endif
            Arguments = "--disable-warning=ExperimentalWarning \"" + Path.Combine(folder, "presence.mjs") + "\" --tray-worker"
                + (preferences.Paused ? " --paused" : "") + (preferences.Spoilers ? " --spoilers" : ""),
            WorkingDirectory = folder,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        start.EnvironmentVariables["WUWA_PRESENCE_DATA_DIRECTORY"] = settingsFolder;
#if INSTALLED
        start.EnvironmentVariables["WUWA_PRESENCE_INSTALLED"] = "1";
#endif
        try
        {
            worker = Process.Start(start);
            worker.OutputDataReceived += (sender, args) =>
            {
                if (args.Data == null) return;
                try
                {
                    if (args.Data.StartsWith("{\"event\":\"state\""))
                        snapshots.Enqueue(new JavaScriptSerializer().Deserialize<ActivitySnapshot>(args.Data));
                    else if (args.Data.StartsWith("{\"event\":\"update\""))
                        updates.Enqueue(new JavaScriptSerializer().Deserialize<ApplicationUpdate>(args.Data));
                }
                catch (ArgumentException error) { errors.Enqueue(error.Message); }
                catch (InvalidOperationException error) { errors.Enqueue(error.Message); }
            };
            worker.ErrorDataReceived += (sender, args) =>
            {
                if (!String.IsNullOrWhiteSpace(args.Data)) errors.Enqueue(args.Data);
            };
            worker.BeginOutputReadLine();
            worker.BeginErrorReadLine();
        }
        catch (Exception error)
        {
            snapshot.connection = "Companion stopped";
            lastError = "Could not start Node.js. " + error.Message;
            showOnNextTick = true;
        }
    }

    private void Send(string command)
    {
        if (worker == null || worker.HasExited) return;
        try
        {
            worker.StandardInput.WriteLine(command);
            worker.StandardInput.Flush();
        }
        catch (IOException error) { lastError = error.Message; }
    }

    private void UpdateTray()
    {
        if (exit.WaitOne(0))
        {
            ExitThread();
            return;
        }
        ActivitySnapshot next;
        while (snapshots.TryDequeue(out next))
            snapshot = next;
        string error;
        while (errors.TryDequeue(out error))
            lastError = error;
        if (worker != null && worker.HasExited)
            snapshot = new ActivitySnapshot { connection = "Companion stopped", error = lastError };
        ApplicationUpdate update;
        while (updates.TryDequeue(out update))
            StartUpdate(update);
        RefreshPreview();
        if (showOnNextTick || show.WaitOne(0))
        {
            showOnNextTick = false;
            ShowPreview();
        }
    }

    private void StartUpdate(ApplicationUpdate update)
    {
        if (updateStarted || update == null || !Regex.IsMatch(update.version ?? "", @"\A\d{1,5}\.\d{1,5}\.\d{1,5}\z")) return;
        string expected = Path.Combine(settingsFolder, "updates", "WuWaPresence-Setup-" + update.version + "-x64.exe");
        if (!String.Equals(expected, update.installer, StringComparison.OrdinalIgnoreCase) || !File.Exists(expected)) return;
        try
        {
            var start = new ProcessStartInfo
            {
                FileName = expected,
                Arguments = "/S /UPDATE=1 /D=" + folder.TrimEnd(Path.DirectorySeparatorChar),
                WorkingDirectory = settingsFolder,
                UseShellExecute = false,
                CreateNoWindow = true
            };
            using (var installer = Process.Start(start))
                updateStarted = installer != null;
            if (updateStarted) Notify("Installing WuWa Presence " + update.version + ".");
        }
        catch (Exception error) { Notify("Could not start the verified update. " + error.Message); }
    }

    private string LoginCommand
    {
        get { return "\"" + Application.ExecutablePath + "\" --startup"; }
    }

    private bool StartsWithWindows()
    {
        using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKey))
            return key != null && String.Equals(key.GetValue(RunValue) as string, LoginCommand, StringComparison.OrdinalIgnoreCase);
    }

    private void UpdateMenu()
    {
        pauseItem.Text = preferences.Paused ? "Resume sharing" : "Pause sharing";
        spoilerItem.Checked = preferences.Spoilers;
        try { startupItem.Checked = StartsWithWindows(); }
        catch (Exception error) { lastError = error.Message; }
    }

    private void ToggleStartup()
    {
        try
        {
            bool enabled = StartsWithWindows();
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (enabled) key.DeleteValue(RunValue, false);
                else key.SetValue(RunValue, LoginCommand, RegistryValueKind.String);
            }
            UpdateMenu();
        }
        catch (Exception error) { Notify("Could not change launch at login. " + error.Message); }
    }

    private void TogglePause()
    {
        preferences.Paused = !preferences.Paused;
        Send(preferences.Paused ? "pause" : "resume");
        SavePreferences();
        UpdateMenu();
        RefreshPreview();
    }

    private void ToggleSpoilers()
    {
        preferences.Spoilers = !preferences.Spoilers;
        Send(preferences.Spoilers ? "spoilers-on" : "spoilers-off");
        SavePreferences();
        UpdateMenu();
        RefreshPreview();
    }

    private void ShowPreview()
    {
        if (preview == null)
        {
            preview = new Form
            {
                Text = "WuWa Presence",
                Icon = artwork,
                Font = SystemFonts.MessageBoxFont,
                AutoScaleMode = AutoScaleMode.Font,
                ClientSize = new Size(440, 170),
                StartPosition = FormStartPosition.CenterScreen,
                FormBorderStyle = FormBorderStyle.FixedDialog,
                MaximizeBox = false,
                MinimizeBox = false,
                Padding = new Padding(16),
                KeyPreview = true
            };
            connection = new Label { Dock = DockStyle.Top, Height = 34, TextAlign = ContentAlignment.MiddleLeft };
            activityText = new TextBox
            {
                Dock = DockStyle.Fill,
                ReadOnly = true,
                Multiline = true,
                ScrollBars = ScrollBars.Vertical,
                AccessibleName = "Discord activity"
            };
            preview.Controls.Add(activityText);
            preview.Controls.Add(connection);
            preview.KeyDown += (sender, args) => { if (args.KeyCode == Keys.Escape) preview.Close(); };
            preview.FormClosed += (sender, args) => preview = null;
        }
        RefreshPreview();
        preview.Show();
        if (preview.WindowState == FormWindowState.Minimized) preview.WindowState = FormWindowState.Normal;
        preview.Activate();
    }

    private void RefreshPreview()
    {
        if (preview == null) return;
        connection.Text = preferences.Paused ? "Sharing paused" : snapshot.connection;
        string text = preferences.Paused ? "Your companion activity is paused."
            : snapshot.details != null && snapshot.spoilers != preferences.Spoilers ? "Updating privacy settings."
            : snapshot.details != null
                ? "Wuthering Waves" + Environment.NewLine + snapshot.details + Environment.NewLine + snapshot.state
                : snapshot.error ?? lastError ?? "Activity appears here when Discord receives it.";
        if (activityText.Text != text) activityText.Text = text;
    }

    private void CopyDiagnostics()
    {
        string revision = snapshot.mapRevision;
        if (revision != null && revision.Length > 12) revision = revision.Substring(0, 12);
        var lines = new[]
        {
            "WuWa Presence diagnostics",
            "Discord  " + snapshot.connection,
            "Sharing paused  " + (preferences.Paused ? "Yes" : "No"),
            "Spoiler mode  " + (preferences.Spoilers ? "On" : "Off"),
            "Game version  " + (snapshot.gameVersion ?? "Unknown"),
            "Map catalog  " + (revision ?? "Unavailable"),
            "Area ID  " + (snapshot.areaId ?? "Unknown"),
            "Instance ID  " + (snapshot.instanceId ?? "Unknown"),
            "Map ID  " + (snapshot.mapId ?? "Unknown")
        };
        try
        {
            Clipboard.SetText(String.Join(Environment.NewLine, lines));
            Notify("Diagnostics copied.");
        }
        catch (Exception error) { Notify("Could not copy diagnostics. " + error.Message); }
    }

    private void Notify(string message)
    {
        icon.ShowBalloonTip(3000, "WuWa Presence", message, ToolTipIcon.Info);
    }

    protected override void ExitThreadCore()
    {
        timer.Stop();
        icon.Visible = false;
        if (worker != null && !worker.HasExited)
        {
            Send("quit");
            if (!worker.WaitForExit(4000) && !worker.HasExited) worker.Kill();
        }
        if (preview != null) preview.Close();
        base.ExitThreadCore();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            timer.Dispose();
            icon.Dispose();
            menu.Dispose();
            artwork.Dispose();
            if (worker != null) worker.Dispose();
        }
        base.Dispose(disposing);
    }
}
