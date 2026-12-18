// Trunk Tool for Windows - the app window.
// Shows app\ui.html in WebView2 and runs app\engine.ps1 (hidden PowerShell) for each action,
// passing the engine's "@@P <percent> <text>" lines to the page as progress.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace TrunkTool
{
    static class Program
    {
        public static readonly string DataDir = @"C:\ProgramData\TrunkTool";
        static readonly string AppLog = Path.Combine(DataDir, "app.log");
        public static string Smoke;   // release test: write the result here and close

        public static void Log(string m)
        {
            try { File.AppendAllText(AppLog, DateTime.Now.ToString("s") + "  " + m + Environment.NewLine); } catch { }
        }

        public static void ShowError(string text)
        {
            Log("ERROR " + text.Replace("\n", " "));
            if (Smoke != null) { try { File.WriteAllText(Smoke, "FAIL " + text); } catch { } Environment.Exit(1); }
            MessageBox.Show(text, "Trunk Tool", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool DeleteFile(string path);

        // Files from a downloaded zip are marked 'from the internet' - clear the mark
        static void Unblock(string dir)
        {
            try { foreach (var f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories)) DeleteFile(f + ":Zone.Identifier"); } catch { }
        }

        [STAThread]
        static void Main()
        {
            Directory.CreateDirectory(DataDir);
            var req = Path.Combine(DataDir, "smoke.request");
            if (File.Exists(req)) { Smoke = File.ReadAllText(req).Trim(); File.Delete(req); }
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += (s, e) => ShowError("Trunk Tool hit an error:\n\n" + e.Exception.Message);
            AppDomain.CurrentDomain.UnhandledException += (s, e) => ShowError("Trunk Tool hit an error:\n\n" + e.ExceptionObject);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            var root = AppDomain.CurrentDomain.BaseDirectory;
            var app = Path.Combine(root, "app");
            Log("Starting Trunk Tool " + Application.ProductVersion + " from " + root);
            if (!File.Exists(Path.Combine(app, "ui.html")) || !File.Exists(Path.Combine(app, "engine.ps1")))
            {
                ShowError("Trunk Tool can't find its 'app' folder.\n\nThe zip has to be extracted first: right-click the downloaded zip > Extract All..., then run Trunk Tool.exe from the extracted 'Trunk Tool' folder (keep the 'app' folder next to it).");
                return;
            }
            Unblock(root);
            try { Log("WebView2 runtime: " + CoreWebView2Environment.GetAvailableBrowserVersionString()); }
            catch
            {
                if (Smoke != null) ShowError("WebView2 runtime missing");
                if (MessageBox.Show("Trunk Tool needs the Microsoft Edge WebView2 Runtime (free, from Microsoft).\n\nOpen the download page?", "Trunk Tool", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes)
                    Process.Start("https://go.microsoft.com/fwlink/p/?LinkId=2124703");
                return;
            }
            Application.Run(new MainForm(app));
        }
    }

    class MainForm : Form
    {
        readonly string app;
        readonly WebView2 wv = new WebView2();
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        bool navDone, firstReply;

        static readonly Dictionary<string, string> Actions = new Dictionary<string, string> {
            { "state", "State" }, { "adapters", "Adapters" }, { "trunk", "Trunk" }, { "normal", "Normal" }, { "status", "Status" },
            { "saveShow", "SaveShow" }, { "deleteShow", "DeleteShow" }, { "savePrefs", "SavePrefs" }, { "importShow", "ImportShow" } };

        public MainForm(string appDir)
        {
            app = appDir;
            Text = "Trunk Tool";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(1020, 740);
            MinimumSize = new Size(880, 620);
            BackColor = DarkMode() ? Color.FromArgb(30, 30, 30) : Color.FromArgb(245, 245, 247);
            wv.Dock = DockStyle.Fill;
            wv.DefaultBackgroundColor = BackColor;
            wv.CreationProperties = new CoreWebView2CreationProperties {
                UserDataFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TrunkTool", "WebView2") };
            Controls.Add(wv);
            Shown += async (s, e) => await StartWebView();
        }

        // ---------- title bar follows Windows light / dark ----------
        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
        static bool DarkMode()
        {
            try { using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")) return k != null && (k.GetValue("AppsUseLightTheme") as int?) == 0; }
            catch { return false; }
        }
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int on = DarkMode() ? 1 : 0;
            try { DwmSetWindowAttribute(Handle, 20, ref on, 4); } catch { }
        }

        async Task StartWebView()
        {
            try
            {
                Program.Log("Window shown, starting WebView2");
                await wv.EnsureCoreWebView2Async(null);
                Program.Log("WebView2 ready");
                var st = wv.CoreWebView2.Settings;
                st.AreDevToolsEnabled = false; st.IsStatusBarEnabled = false; st.AreDefaultContextMenusEnabled = false; st.IsZoomControlEnabled = false;
                wv.CoreWebView2.WebMessageReceived += (s, a) => { try { OnMessage(a.TryGetWebMessageAsString()); } catch (Exception ex) { Program.Log("Message error: " + ex.Message); } };
                wv.CoreWebView2.NavigationCompleted += (s, a) => { Program.Log("Page loaded (ok: " + a.IsSuccess + ")"); navDone = true; };
                wv.CoreWebView2.NavigateToString(File.ReadAllText(Path.Combine(app, "ui.html"), Encoding.UTF8));
                Program.Log("Loading the page");
                if (Program.Smoke != null) RunSmokeTest();
            }
            catch (Exception ex) { Program.ShowError("Trunk Tool could not open its window:\n\n" + ex.Message); Close(); }
        }

        void Post(object msg) { if (wv.CoreWebView2 != null) wv.CoreWebView2.PostWebMessageAsString(json.Serialize(msg)); }
        void Reply(object id, string resJson) { if (wv.CoreWebView2 != null) wv.CoreWebView2.PostWebMessageAsString("{\"id\":" + json.Serialize(id) + ",\"res\":" + resJson + "}"); }

        void OnMessage(string raw)
        {
            var m = json.Deserialize<Dictionary<string, object>>(raw);
            var id = m["id"];
            var action = m.ContainsKey("action") ? m["action"] as string : "";
            var data = m.ContainsKey("data") ? m["data"] : null;
            if (action == "openFolder")
            {
                var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "Trunk Tool", "Shows");
                Directory.CreateDirectory(dir);
                Process.Start("explorer.exe", "\"" + dir + "\"");
                Reply(id, "{}");
                return;
            }
            if (action == "importShow")
            {
                using (var d = new OpenFileDialog { Filter = "Trunk Tool show (*.json)|*.json", Title = "Pick a show file to add" })
                {
                    if (d.ShowDialog(this) != DialogResult.OK) { Reply(id, "{\"text\":\"Import cancelled.\"}"); return; }
                    data = new Dictionary<string, object> { { "path", d.FileName } };
                }
            }
            string engineAction;
            if (!Actions.TryGetValue(action ?? "", out engineAction)) { Reply(id, "{\"text\":\"Unknown action\"}"); return; }
            RunEngine(id, engineAction, data);
        }

        // ---------- engine.ps1 in the background ----------
        void RunEngine(object id, string action, object data)
        {
            var pf = "none";
            if (data != null)
            {
                pf = Path.Combine(Path.GetTempPath(), "trunktool_" + Guid.NewGuid().ToString("N") + ".json");
                File.WriteAllText(pf, json.Serialize(data), new UTF8Encoding(false));
            }
            var psi = new ProcessStartInfo("powershell.exe",
                "-NoProfile -ExecutionPolicy Bypass -File \"" + Path.Combine(app, "engine.ps1") + "\" -Action " + action + " -PayloadFile \"" + pf + "\"")
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, WorkingDirectory = app
            };
            var p = new Process { StartInfo = psi, EnableRaisingEvents = true };
            var result = (string)null;
            var other = new StringBuilder();
            p.OutputDataReceived += (s, e) =>
            {
                if (e.Data == null) return;
                if (e.Data.StartsWith("@@RESULT ")) { result = e.Data.Substring(9); return; }
                if (e.Data.StartsWith("@@P "))
                {
                    var rest = e.Data.Substring(4); var sp = rest.IndexOf(' ');
                    int pct; int.TryParse(sp < 0 ? rest : rest.Substring(0, sp), out pct);
                    var text = sp < 0 ? "" : rest.Substring(sp + 1);
                    BeginInvoke((Action)(() => Post(new Dictionary<string, object> { { "progress", new Dictionary<string, object> { { "id", id }, { "pct", pct }, { "text", text } } } })));
                    return;
                }
                lock (other) other.AppendLine(e.Data);
            };
            p.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (other) other.AppendLine(e.Data); };
            p.Exited += (s, e) =>
            {
                p.WaitForExit();   // drain the output
                BeginInvoke((Action)(() =>
                {
                    if (result != null)
                    {
                        Reply(id, result);
                        if (!firstReply) { firstReply = true; Program.Log("Engine answered"); }
                    }
                    else
                    {
                        string text; lock (other) text = other.ToString();
                        Program.Log("Engine gave no result for " + action + ": " + text.Replace("\n", " "));
                        Reply(id, json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "The engine did not answer - see Activity" }, { "text", text } }));
                    }
                    p.Dispose();
                }));
            };
            p.Start();
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
        }

        // ---------- release test ----------
        async void RunSmokeTest()
        {
            var start = DateTime.Now;
            try
            {
                while ((DateTime.Now - start).TotalSeconds < 90)
                {
                    await Task.Delay(500);
                    if (!navDone) continue;
                    var raw = await wv.CoreWebView2.ExecuteScriptAsync("JSON.stringify({shows:(window.S&&S.shows.length)||0,adapters:(window.S&&S.adapters.length)||0,version:(window.S&&S.version)||'',prefs:!!document.getElementById('prefsPage'),progress:!!document.getElementById('prog')})");
                    var inner = json.Deserialize<string>(raw);
                    var r = inner == null ? null : json.Deserialize<Dictionary<string, object>>(inner);
                    if (r != null && Convert.ToInt32(r["shows"]) > 0)
                    {
                        File.WriteAllText(Program.Smoke, "OK shows=" + r["shows"] + " adapters=" + r["adapters"] + " version=" + r["version"] + " prefs=" + r["prefs"] + " progress=" + r["progress"]);
                        Close(); return;
                    }
                }
                File.WriteAllText(Program.Smoke, "FAIL timeout (page loaded: " + navDone + ")");
            }
            catch (Exception ex) { File.WriteAllText(Program.Smoke, "FAIL smoke: " + ex.Message); }
            Close();
        }
    }
}
