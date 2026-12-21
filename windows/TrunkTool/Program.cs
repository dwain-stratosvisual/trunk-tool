// Trunk Tool for Windows - the app window.
// Shows app\ui.html in WebView2 and runs app\engine.ps1 (hidden PowerShell) for each action,
// passing the engine's "@@P <percent> <text>" lines to the page as progress.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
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
            { "saveShow", "SaveShow" }, { "deleteShow", "DeleteShow" }, { "savePrefs", "SavePrefs" }, { "importShow", "ImportShow" }, { "danteInfo", "DanteInfo" }, { "danteSet", "DanteSet" } };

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
                st.AreBrowserAcceleratorKeysEnabled = false;   // no F5 / Ctrl+R reload (copy & paste still work)
                wv.CoreWebView2.WebMessageReceived += (s, a) => { try { OnMessage(a.TryGetWebMessageAsString()); } catch (Exception ex) { Program.Log("Message error: " + ex.Message); } };
                wv.CoreWebView2.NavigationCompleted += (s, a) => { Program.Log("Page loaded (ok: " + a.IsSuccess + ")"); navDone = true; };
                wv.CoreWebView2.Navigate(new Uri(Path.Combine(app, "ui.html")).AbsoluteUri);   // from the file, so a reload brings the app back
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
            if (action == "pickImage")
            {
                using (var d = new OpenFileDialog { Filter = "Images (*.png;*.jpg;*.jpeg;*.svg;*.gif;*.webp;*.bmp)|*.png;*.jpg;*.jpeg;*.svg;*.gif;*.webp;*.bmp", Title = "Pick a logo image (PNG with a transparent background works best)" })
                {
                    if (d.ShowDialog(this) != DialogResult.OK) { Reply(id, "{\"cancelled\":true}"); return; }
                    var fi = new FileInfo(d.FileName);
                    if (fi.Length > 8000000) { Reply(id, "{\"error\":\"That image is over 8 MB - pick a smaller one.\"}"); return; }
                    var ext = fi.Extension.ToLowerInvariant().TrimStart('.');
                    var mime = ext == "svg" ? "image/svg+xml" : ext == "jpg" || ext == "jpeg" ? "image/jpeg" : "image/" + ext;
                    Reply(id, json.Serialize(new Dictionary<string, object> { { "dataUrl", "data:" + mime + ";base64," + Convert.ToBase64String(File.ReadAllBytes(d.FileName)) }, { "name", fi.Name } }));
                }
                return;
            }
            if (action == "ping") { DoPing(id, data); return; }
            if (action == "link") { Uplink.Run(data as Dictionary<string, object>).ContinueWith(t => BeginInvoke((Action)(() => Reply(id, json.Serialize(t.IsFaulted ? new Dictionary<string, object> { { "done", true }, { "results", new Dictionary<string, object>() }, { "error", t.Exception.InnerException.Message } } : t.Result))))); return; }
            if (action == "linkOpen")
            {
                var k = Uplink.SafeKey((data as Dictionary<string, object>)?["key"] as string ?? "");
                Directory.CreateDirectory(Uplink.Root);
                var target = k.Length > 0 && Directory.Exists(Path.Combine(Uplink.Root, k)) ? Path.Combine(Uplink.Root, k) : Uplink.Root;
                Process.Start("explorer.exe", "\"" + target + "\"");
                Reply(id, "{}"); return;
            }
            if (action == "linkSetPassword") { Reply(id, json.Serialize(Uplink.SetPassword(data as Dictionary<string, object>))); return; }
            if (action == "setTheme")
            {
                var td = data as Dictionary<string, object>;
                var dark = td != null && td.ContainsKey("dark") && Equals(td["dark"], true);
                int on = dark ? 1 : 0;
                try { DwmSetWindowAttribute(Handle, 20, ref on, 4); } catch { }
                BackColor = dark ? Color.FromArgb(30, 30, 30) : Color.FromArgb(245, 245, 247);
                wv.DefaultBackgroundColor = BackColor;
                Width += 1; Width -= 1;   // repaint the title bar
                Reply(id, "{}");
                return;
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

        // ---------- rack monitor: native ping, all IPs at once ----------
        async void DoPing(object id, object data)
        {
            var ips = new List<string>();
            var d = data as Dictionary<string, object>;
            if (d != null && d.ContainsKey("ips") && d["ips"] is System.Collections.IEnumerable list)
                foreach (var x in list)
                {
                    var s = x as string; IPAddress a;
                    if (s != null && IPAddress.TryParse(s, out a) && a.AddressFamily == AddressFamily.InterNetwork && !ips.Contains(s)) ips.Add(s);
                }
            var done = await Task.WhenAll(ips.Select(async ip =>
            {
                try
                {
                    using (var p = new Ping())
                    {
                        var r = await p.SendPingAsync(ip, 1000);
                        return new KeyValuePair<string, object>(ip, r.Status == IPStatus.Success ? (object)(double)r.RoundtripTime : null);
                    }
                }
                catch { return new KeyValuePair<string, object>(ip, null); }
            }));
            var results = new Dictionary<string, object>();
            foreach (var kv in done) results[kv.Key] = kv.Value;
            Reply(id, json.Serialize(new Dictionary<string, object> { { "done", true }, { "results", results }, { "local", LocalAddresses() } }));
        }

        static List<object> LocalAddresses()
        {
            var l = new List<object>();
            try
            {
                foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    foreach (var ua in ni.GetIPProperties().UnicastAddresses)
                    {
                        if (ua.Address.AddressFamily != AddressFamily.InterNetwork || ua.IPv4Mask == null) continue;
                        int bits = 0;
                        foreach (var b in ua.IPv4Mask.GetAddressBytes()) for (int v = b; v != 0; v >>= 1) bits += v & 1;
                        l.Add(new Dictionary<string, object> { { "ip", ua.Address.ToString() }, { "prefix", bits }, { "name", ni.Name } });
                    }
                }
            }
            catch { }
            return l;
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
                    var raw = await wv.CoreWebView2.ExecuteScriptAsync("window.TT && TT.smoke ? TT.smoke() : ''");
                    var inner = json.Deserialize<string>(raw);
                    var r = string.IsNullOrEmpty(inner) ? null : json.Deserialize<Dictionary<string, object>>(inner);
                    if (r != null && Convert.ToInt32(r["shows"]) > 0 && (r["ping"] as string) != "wait")
                    {
                        var good = (r["ping"] as string) == "ok" && Equals(r["rack"], true) && ((r.ContainsKey("uplink") ? r["uplink"] as string : "") ?? "").StartsWith("ok");
                        File.WriteAllText(Program.Smoke, (good ? "OK " : "FAIL ") + inner);
                        Close(); return;
                    }
                }
                File.WriteAllText(Program.Smoke, "FAIL timeout (page loaded: " + navDone + ")");
            }
            catch (Exception ex) { File.WriteAllText(Program.Smoke, "FAIL smoke: " + ex.Message); }
            Close();
        }
    }

    // ---------- Uplink: each server's share linked into its own folder (a folder link to \\ip\share) ----------
    static class Uplink
    {
        public static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Trunk Tool Links");
        static readonly string Vault = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TrunkTool", "uplink.dat");
        static readonly JavaScriptSerializer J = new JavaScriptSerializer();
        static readonly object VaultLock = new object();

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct NETRESOURCE { public int dwScope, dwType, dwDisplayType, dwUsage; public string lpLocalName, lpRemoteName, lpComment, lpProvider; }
        [DllImport("mpr.dll", CharSet = CharSet.Unicode)] static extern int WNetAddConnection2(ref NETRESOURCE nr, string password, string user, int flags);
        [DllImport("mpr.dll", CharSet = CharSet.Unicode)] static extern int WNetCancelConnection2(string name, int flags, bool force);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool GetDiskFreeSpaceEx(string dir, out ulong freeForUser, out ulong total, out ulong totalFree);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateSymbolicLink(string link, string target, int flags);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool RemoveDirectory(string path);
        [DllImport("iphlpapi.dll")] static extern int GetBestInterface(uint destAddr, out uint bestIfIndex);
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct CREDENTIAL { public int Flags; public int Type; public string TargetName; public string Comment; public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist; public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; }
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredWrite(ref CREDENTIAL c, int flags);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredRead(string target, int type, int flags, out IntPtr cred);
        [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
        const string CredNote = "Trunk Tool Uplink";
        static readonly Dictionary<string, uint> Constrained = new Dictionary<string, uint>();
        static readonly Dictionary<string, string> CredDone = new Dictionary<string, string>();

        // Windows spreads SMB over every network it shares with the server; pin it to the one the server is linked through.
        // Re-done when that adapter changes (the trunk was rebuilt), because a constraint on a gone adapter makes SMB ignore them all.
        static void EnsureConstraint(string ip)
        {
            IPAddress a; uint idx;
            if (!IPAddress.TryParse(ip, out a) || GetBestInterface(BitConverter.ToUInt32(a.GetAddressBytes(), 0), out idx) != 0) return;
            lock (Constrained) { uint was; if (Constrained.TryGetValue(ip, out was) && was == idx) return; Constrained[ip] = idx; }
            var cmd = "$ErrorActionPreference='SilentlyContinue'; Get-SmbMultichannelConstraint -ServerName '" + ip + "' | Remove-SmbMultichannelConstraint -Confirm:$false; " +
                      "New-SmbMultichannelConstraint -ServerName '" + ip + "' -InterfaceIndex " + idx + " -Force | Out-Null; Update-SmbMultichannelConnection -ServerName '" + ip + "'";
            try
            {
                var psi = new ProcessStartInfo("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -Command \"" + cmd + "\"") { CreateNoWindow = true, UseShellExecute = false };
                using (var pr = Process.Start(psi)) if (!pr.WaitForExit(30000)) { try { pr.Kill(); } catch { } lock (Constrained) Constrained.Remove(ip); }
                Program.Log("uplink: " + ip + " kept on interface " + idx);
            }
            catch (Exception ex) { lock (Constrained) Constrained.Remove(ip); Program.Log("uplink constraint " + ip + ": " + ex.Message); }
        }

        // Trunk Tool runs as admin, so its connection is invisible to Explorer; a saved login lets Explorer and other apps connect on their own
        // (an explicit guest login works where Windows blocks the anonymous guest fallback). Never replaces a login someone else saved.
        static void EnsureCred(string ip, string user, string pw)
        {
            var u = user.Length > 0 ? user : "guest";
            lock (CredDone) { string was; if (CredDone.TryGetValue(ip, out was) && was == u) return; }
            IntPtr cp;
            if (CredRead(ip, 2, 0, out cp))
            {
                var c = (CREDENTIAL)Marshal.PtrToStructure(cp, typeof(CREDENTIAL)); CredFree(cp);
                if (c.Comment != CredNote || (c.UserName == u && pw.Length == 0)) { lock (CredDone) CredDone[ip] = u; return; }
            }
            var blob = Encoding.Unicode.GetBytes(pw ?? ""); var mem = Marshal.AllocCoTaskMem(Math.Max(1, blob.Length));
            try
            {
                Marshal.Copy(blob, 0, mem, blob.Length);
                var cred = new CREDENTIAL { Type = 2, TargetName = ip, UserName = u, Comment = CredNote, CredentialBlob = blob.Length > 0 ? mem : IntPtr.Zero, CredentialBlobSize = blob.Length, Persist = 2 };
                if (CredWrite(ref cred, 0)) { lock (CredDone) CredDone[ip] = u; Program.Log("uplink: saved the " + u + " login for " + ip); }
                else Program.Log("uplink: could not save the login for " + ip + " (" + Marshal.GetLastWin32Error() + ")");
            }
            finally { Marshal.FreeCoTaskMem(mem); }
        }

        public static string SafeKey(string k)
        {
            var sb = new StringBuilder();
            foreach (var c in k ?? "") sb.Append(char.IsLetterOrDigit(c) && c < 128 || c == ' ' || c == '.' || c == '_' || c == '-' ? c : '-');
            var r = sb.ToString().Trim(' ', '.'); return r.Length > 60 ? r.Substring(0, 60) : r;
        }
        static string Str(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v != null ? v.ToString() : ""; }

        static Dictionary<string, string> LoadVault()
        {
            try { if (File.Exists(Vault)) return J.Deserialize<Dictionary<string, string>>(File.ReadAllText(Vault)) ?? new Dictionary<string, string>(); } catch { }
            return new Dictionary<string, string>();
        }
        static string GetPassword(string acct)
        {
            lock (VaultLock)
            {
                string b; if (!LoadVault().TryGetValue(acct, out b)) return null;
                try { return Encoding.UTF8.GetString(System.Security.Cryptography.ProtectedData.Unprotect(Convert.FromBase64String(b), null, System.Security.Cryptography.DataProtectionScope.CurrentUser)); } catch { return null; }
            }
        }
        public static Dictionary<string, object> SetPassword(Dictionary<string, object> d)
        {
            try
            {
                var ip = Str(d, "ip"); var share = Str(d, "share"); var user = Str(d, "user"); var pw = Str(d, "password");
                var acct = user + "@" + ip + "/" + share;
                lock (VaultLock)
                {
                    var v = LoadVault();
                    if (pw.Length == 0) v.Remove(acct);
                    else v[acct] = Convert.ToBase64String(System.Security.Cryptography.ProtectedData.Protect(Encoding.UTF8.GetBytes(pw), null, System.Security.Cryptography.DataProtectionScope.CurrentUser));
                    Directory.CreateDirectory(Path.GetDirectoryName(Vault));
                    File.WriteAllText(Vault, J.Serialize(v));
                }
                // So Explorer can open the folder link without asking (stored in this Windows account's Credential Manager)
                if (pw.Length > 0 && user.Length > 0)
                {
                    var psi = new ProcessStartInfo("cmdkey.exe", "/add:" + ip + " /user:\"" + user.Replace("\"", "") + "\" /pass:\"" + pw.Replace("\"", "") + "\"") { CreateNoWindow = true, UseShellExecute = false };
                    using (var p = Process.Start(psi)) p.WaitForExit(5000);
                }
                return new Dictionary<string, object> { { "ok", true } };
            }
            catch (Exception ex) { return new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } }; }
        }

        static bool Reachable(string ip)
        {
            try
            {
                using (var c = new TcpClient())
                {
                    var t = c.ConnectAsync(ip, 445);
                    return t.Wait(2000) && c.Connected;
                }
            }
            catch { return false; }
        }
        // Free / total in KB, or null if the share doesn't answer within the time limit
        static long[] Space(string unc)
        {
            var t = Task.Run(() => { ulong fu, tot, tf; return GetDiskFreeSpaceEx(unc, out fu, out tot, out tf) ? new long[] { (long)(fu / 1024), (long)(tot / 1024) } : null; });
            return t.Wait(6000) ? t.Result : null;
        }
        static bool IsLink(string path) { try { return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0; } catch { return false; } }   // the link itself, even when the server is gone

        static Dictionary<string, object> R(string state, long[] sp = null, string msg = "")
        {
            var r = new Dictionary<string, object> { { "state", state }, { "msg", msg } };
            if (sp != null) { r["free"] = sp[0]; r["total"] = sp[1]; }
            return r;
        }

        static Dictionary<string, object> One(Dictionary<string, object> s, string op)
        {
            var key = SafeKey(Str(s, "key")); var ip = Str(s, "ip"); var share = Str(s, "share"); var user = Str(s, "user");
            if (share.Length == 0) share = "d3 Projects";
            var auto = Equals(s.ContainsKey("auto") ? s["auto"] : null, true);
            IPAddress a;
            if (key.Length == 0 || !IPAddress.TryParse(ip, out a) || a.AddressFamily != AddressFamily.InterNetwork) return R("offline", null, "no IP");
            var unc = "\\\\" + ip + "\\" + share; var link = Path.Combine(Root, key);
            var linked = IsLink(link); var reach = Reachable(ip);
            if (op == "unlink")
            {
                WNetCancelConnection2(unc, 0, true);
                if (linked) RemoveDirectory(link);   // removes only the link, never the server's files
                return R(reach ? "ready" : "offline");
            }
            if (linked)
            {
                if (!reach) return R("stale", null, "linked, but " + ip + " is not answering on port 445");
                var sp = Space(unc + "\\");
                if (sp != null) return R("linked", sp);
                WNetCancelConnection2(unc, 0, true);   // the connection went stale (dock replugged): connect again below
            }
            if (!reach) return R("offline", null, ip + " is not reachable on port 445");
            if (op == "status" || (op == "poll" && !auto)) return R("ready");
            var nr = new NETRESOURCE { dwType = 1, lpRemoteName = unc };
            var u = user.Length > 0 ? user : "guest";
            var code = WNetAddConnection2(ref nr, GetPassword(user + "@" + ip + "/" + share) ?? "", u, 0);
            if (code != 0 && code != 1219 && code != 85) return R("failed", null, new System.ComponentModel.Win32Exception(code).Message);
            var sp2 = Space(unc + "\\");
            if (sp2 == null) return R("failed", null, "connected, but the share \"" + share + "\" didn't answer");
            Directory.CreateDirectory(Root);
            if (!IsLink(link))
            {
                if (Directory.Exists(link) && !Directory.EnumerateFileSystemEntries(link).Any()) Directory.Delete(link);
                if (!CreateSymbolicLink(link, unc + "\\", 1 | 2)) return R("failed", sp2, "could not create the folder link: " + new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()).Message);
            }
            return R("linked", sp2);
        }

        // which link folder points at which share, so a renamed server's old folder can be cleaned up
        static readonly string MapFile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TrunkTool", "links.json");
        static Dictionary<string, string> LoadMap()
        {
            try { var m = J.Deserialize<Dictionary<string, string>>(File.ReadAllText(MapFile)); if (m != null) return new Dictionary<string, string>(m, StringComparer.OrdinalIgnoreCase); } catch { }
            return new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        }
        static void SaveMap(Dictionary<string, string> m) { try { Directory.CreateDirectory(Path.GetDirectoryName(MapFile)); File.WriteAllText(MapFile, J.Serialize(m)); } catch { } }
        static string Unc(Dictionary<string, object> s) { var sh = Str(s, "share"); return ("\\\\" + Str(s, "ip") + "\\" + (sh.Length == 0 ? "d3 Projects" : sh)).ToLowerInvariant(); }

        public static async Task<Dictionary<string, object>> Run(Dictionary<string, object> d)
        {
            var op = Str(d, "op"); if (op != "poll" && op != "link" && op != "unlink") op = "status";
            var list = new List<Dictionary<string, object>>();
            object v;
            if (d != null && d.TryGetValue("servers", out v) && v is System.Collections.IEnumerable e) foreach (var x in e) if (x is Dictionary<string, object> m) list.Add(m);
            var map = LoadMap();
            var keys = new HashSet<string>(list.Select(m => SafeKey(Str(m, "key"))), StringComparer.OrdinalIgnoreCase);
            if (op == "link" || op == "poll")
                foreach (var m in list)   // the server is now linked through another network (new IP): drop the old link so it's made again
                {
                    var k = SafeKey(Str(m, "key")); var p = Path.Combine(Root, k); string was;
                    if (!IsLink(p)) continue;
                    var known = map.TryGetValue(k, out was);
                    if (known && was == Unc(m)) continue;
                    try { RemoveDirectory(p); if (known) WNetCancelConnection2(was, 0, true); map.Remove(k); }
                    catch (Exception ex) { Program.Log("uplink relink " + k + ": " + ex.Message); }
                }
            foreach (var m in list)   // a renamed server: its old link folder moves to the new name
            {
                var k = SafeKey(Str(m, "key")); var u = Unc(m); var link = Path.Combine(Root, k);
                foreach (var old in map.Where(kv => !keys.Contains(kv.Key) && kv.Value == u).Select(kv => kv.Key).ToList())
                {
                    var p = Path.Combine(Root, old);
                    try
                    {
                        if (IsLink(p))
                        {
                            if (op != "unlink" && !IsLink(link) && !Directory.Exists(link)) Directory.Move(p, link);   // renames only the link
                            else RemoveDirectory(p);   // only the old link, never the server's files
                        }
                    }
                    catch (Exception ex) { Program.Log("uplink rename " + old + " -> " + k + ": " + ex.Message); }
                    map.Remove(old);
                }
            }
            var done = await Task.WhenAll(list.Select(m => Task.Run(() => { try { return new KeyValuePair<string, object>(SafeKey(Str(m, "key")), One(m, op)); } catch (Exception ex) { return new KeyValuePair<string, object>(SafeKey(Str(m, "key")), R("failed", null, ex.Message)); } })));
            var res = new Dictionary<string, object>();
            foreach (var kv in done) res[kv.Key] = kv.Value;
            var lockNet = !Equals(d != null && d.ContainsKey("lockNet") ? d["lockNet"] : null, false);
            var saveCred = !Equals(d != null && d.ContainsKey("saveCred") ? d["saveCred"] : null, false);
            if (op != "unlink" && (lockNet || saveCred))
            {
                var linkedNow = list.Where(m => { object r; return res.TryGetValue(SafeKey(Str(m, "key")), out r) && r is Dictionary<string, object> rd && Str(rd, "state") == "linked"; }).ToList();
                if (linkedNow.Count > 0)
                    await Task.Run(() => Parallel.ForEach(linkedNow, m =>
                    {
                        var ip = Str(m, "ip"); var user = Str(m, "user"); var share = Str(m, "share"); if (share.Length == 0) share = "d3 Projects";
                        try { if (lockNet) EnsureConstraint(ip); } catch (Exception ex) { Program.Log("uplink lock " + ip + ": " + ex.Message); }
                        try { if (saveCred) EnsureCred(ip, user, GetPassword(user + "@" + ip + "/" + share) ?? ""); } catch (Exception ex) { Program.Log("uplink cred " + ip + ": " + ex.Message); }
                    }));
            }
            foreach (var m in list)
            {
                var k = SafeKey(Str(m, "key"));
                if (IsLink(Path.Combine(Root, k))) map[k] = Unc(m); else map.Remove(k);
            }
            SaveMap(map);
            return new Dictionary<string, object> { { "done", true }, { "results", res }, { "root", Root } };
        }
    }
}
