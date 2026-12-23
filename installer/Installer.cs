using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("趨勢交易分析工具 安裝程式")]
[assembly: AssemblyProduct("趨勢交易分析工具")]
[assembly: AssemblyDescription("趨勢交易分析工具 Windows 安裝程式")]
[assembly: AssemblyCompany("趨勢交易分析工具")]
[assembly: AssemblyVersion("__ASSEMBLY_VERSION__")]
[assembly: AssemblyFileVersion("__ASSEMBLY_VERSION__")]
[assembly: AssemblyInformationalVersion("__INFORMATIONAL_VERSION__")]

namespace TrendWorkbenchSetup
{
    static class BuildInfo
    {
        public const string Version = "__VERSION__";
        public const string Git = "__GIT_LABEL__";
        public const string BuiltAt = "__BUILT_AT__";
    }

    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            bool silent = false, uninstall = false, removeData = false;
            bool noShortcuts = false, noRegistry = false, noLaunch = false;
            string dir = null;
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (a == "--silent" || a == "/S") silent = true;
                else if (a == "--uninstall" || a == "/uninstall") uninstall = true;
                else if (a == "--remove-data") removeData = true;
                else if (a == "--no-shortcuts") noShortcuts = true;
                else if (a == "--no-registry") noRegistry = true;
                else if (a == "--no-launch") noLaunch = true;
                else if (a.StartsWith("--dir=", StringComparison.OrdinalIgnoreCase)) dir = a.Substring(6).Trim('"');
                else if (a == "--dir" && i + 1 < args.Length) dir = args[++i].Trim('"');
            }
            try
            {
                if (uninstall) return Uninstaller.Run(silent, removeData);
                if (silent)
                {
                    InstallerEngine.Install(dir, !noShortcuts, !noShortcuts, !noRegistry, null);
                    if (!noLaunch) InstallerEngine.LaunchApp(dir);
                    return 0;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new SetupForm(dir));
                return 0;
            }
            catch (Exception ex)
            {
                try
                {
                    File.AppendAllText(Path.Combine(Path.GetTempPath(), "TrendWorkbenchSetup.log"), DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + (uninstall ? "uninstall" : "install") + " ERROR: " + ex.ToString() + Environment.NewLine, Encoding.UTF8);
                }
                catch { }
                if (!silent)
                {
                    try { MessageBox.Show("操作失敗：" + ex.Message, "趨勢交易分析工具", MessageBoxButtons.OK, MessageBoxIcon.Error); } catch { }
                }
                return 1;
            }
        }
    }

    static class Util
    {
        public static string DefaultInstallDir()
        {
            return Path.Combine(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs"), "趨勢交易分析工具");
        }
        public static string PowerShellPath()
        {
            string sys = Environment.GetFolderPath(Environment.SpecialFolder.System);
            return Path.Combine(Path.Combine(sys, "WindowsPowerShell"), Path.Combine("v1.0", "powershell.exe"));
        }
        public static bool SamePath(string a, string b)
        {
            try
            {
                return string.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
            }
            catch { return false; }
        }
        public static void StopInstalledService(string targetDir)
        {
            string script = Path.Combine(targetDir, "停止本機服務.ps1");
            if (!File.Exists(script)) return;
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = PowerShellPath();
                psi.Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\" -Quiet";
                psi.WorkingDirectory = targetDir;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                using (Process p = Process.Start(psi))
                {
                    if (p != null) p.WaitForExit(12000);
                }
            }
            catch { }
            Thread.Sleep(350);
        }
        public static void CreateShortcut(string lnkPath, string targetDir)
        {
            string target = Path.Combine(targetDir, "啟動.exe");
            string folder = Path.GetDirectoryName(lnkPath);
            if (!string.IsNullOrEmpty(folder) && !Directory.Exists(folder)) Directory.CreateDirectory(folder);
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) throw new InvalidOperationException("無法建立捷徑（缺少 WScript.Shell）。");
            dynamic shell = Activator.CreateInstance(shellType);
            dynamic shortcut = shell.CreateShortcut(lnkPath);
            shortcut.TargetPath = target;
            shortcut.WorkingDirectory = targetDir;
            shortcut.IconLocation = target + ",0";
            shortcut.Description = "趨勢交易分析工具";
            shortcut.Save();
            if (!File.Exists(lnkPath)) throw new InvalidOperationException("捷徑未建立：" + lnkPath);
        }
        public static void RemoveShortcuts()
        {
            try { DeleteIfExists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "趨勢交易分析工具.lnk")); } catch { }
            try { DeleteIfExists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "趨勢交易分析工具.lnk")); } catch { }
        }
        public static void DeleteIfExists(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); } catch { }
        }
        public static long DirectorySize(string dir)
        {
            long total = 0;
            try
            {
                foreach (string f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
                {
                    try { total += new FileInfo(f).Length; } catch { }
                }
            }
            catch { }
            return total;
        }
    }

    static class InstallerEngine
    {
        public const string AppName = "趨勢交易分析工具";
        public const string UninstallName = "卸載.exe";
        public const string RegistryKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\TrendTradingWorkbench";

        public static void Install(string requestedDir, bool createDesktopShortcut, bool createStartMenuShortcut, bool writeRegistry, Action<int, string> report)
        {
            string targetDir = string.IsNullOrEmpty(requestedDir) ? Util.DefaultInstallDir() : requestedDir;
            targetDir = Path.GetFullPath(targetDir).TrimEnd('\\');
            if (targetDir.Length <= 3 || Util.SamePath(targetDir, Path.GetPathRoot(targetDir))) throw new InvalidOperationException("安裝路徑無效。");
            Directory.CreateDirectory(targetDir);
            if (report != null) report(0, "準備安裝…");
            Util.StopInstalledService(targetDir);
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream res = asm.GetManifestResourceStream("payload.dat"))
            {
                if (res == null) throw new InvalidOperationException("安裝包內容缺失。");
                byte[] payloadBytes;
                using (MemoryStream buffered = new MemoryStream())
                {
                    byte[] key = Encoding.ASCII.GetBytes("TrendWorkbenchPayload2026");
                    byte[] chunk = new byte[81920];
                    int read, offset = 0;
                    while ((read = res.Read(chunk, 0, chunk.Length)) > 0)
                    {
                        for (int i = 0; i < read; i++) chunk[i] ^= key[(offset + i) % key.Length];
                        offset += read;
                        buffered.Write(chunk, 0, read);
                    }
                    payloadBytes = buffered.ToArray();
                }
                using (MemoryStream payloadStream = new MemoryStream(payloadBytes))
                using (ZipArchive zip = new ZipArchive(payloadStream, ZipArchiveMode.Read))
                {
                    long total = 0;
                    foreach (ZipArchiveEntry e in zip.Entries) total += e.Length;
                    long done = 0;
                    int lastPct = -1;
                    string baseFull = targetDir + Path.DirectorySeparatorChar;
                    foreach (ZipArchiveEntry entry in zip.Entries)
                    {
                        string name = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                        if (string.IsNullOrEmpty(name)) continue;
                        string dest = Path.GetFullPath(Path.Combine(targetDir, name));
                        if (!dest.StartsWith(baseFull, StringComparison.OrdinalIgnoreCase) && !string.Equals(dest, targetDir, StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException("安裝包路徑無效：" + entry.FullName);
                        if (name.EndsWith(Path.DirectorySeparatorChar.ToString()) || string.IsNullOrEmpty(entry.Name))
                        {
                            Directory.CreateDirectory(dest);
                            continue;
                        }
                        Directory.CreateDirectory(Path.GetDirectoryName(dest));
                        using (Stream input = entry.Open())
                        using (FileStream output = new FileStream(dest, FileMode.Create, FileAccess.Write, FileShare.None))
                        {
                            byte[] buffer = new byte[81920];
                            int read;
                            while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
                            {
                                output.Write(buffer, 0, read);
                                done += read;
                                if (report != null && total > 0)
                                {
                                    int pct = (int)(done * 100 / total);
                                    if (pct >= 100) pct = 99;
                                    if (pct != lastPct)
                                    {
                                        lastPct = pct;
                                        report(pct, "正在安裝 " + entry.Name + "…");
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Directory.CreateDirectory(Path.Combine(targetDir, "data"));
            Directory.CreateDirectory(Path.Combine(targetDir, "logs"));
            string self = Assembly.GetExecutingAssembly().Location;
            string uninstaller = Path.Combine(targetDir, UninstallName);
            if (!Util.SamePath(self, uninstaller)) File.Copy(self, uninstaller, true);
            if (createDesktopShortcut || createStartMenuShortcut)
            {
                if (report != null) report(99, "建立捷徑…");
                if (createDesktopShortcut) Util.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), AppName + ".lnk"), targetDir);
                if (createStartMenuShortcut) Util.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), AppName + ".lnk"), targetDir);
            }
            if (writeRegistry)
            {
                if (report != null) report(99, "寫入解除安裝資訊…");
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RegistryKey))
                {
                    if (key != null)
                    {
                        long sizeKb = Util.DirectorySize(targetDir) / 1024;
                        if (sizeKb > int.MaxValue) sizeKb = 0;
                        string exe = Path.Combine(targetDir, "啟動.exe");
                        key.SetValue("DisplayName", AppName, RegistryValueKind.String);
                        key.SetValue("DisplayVersion", BuildInfo.Version, RegistryValueKind.String);
                        key.SetValue("BuildGit", BuildInfo.Git, RegistryValueKind.String);
                        key.SetValue("BuildTime", BuildInfo.BuiltAt, RegistryValueKind.String);
                        key.SetValue("Publisher", AppName, RegistryValueKind.String);
                        key.SetValue("InstallLocation", targetDir, RegistryValueKind.String);
                        key.SetValue("DisplayIcon", exe + ",0", RegistryValueKind.String);
                        key.SetValue("UninstallString", "\"" + uninstaller + "\" --uninstall", RegistryValueKind.String);
                        key.SetValue("QuietUninstallString", "\"" + uninstaller + "\" --uninstall --silent", RegistryValueKind.String);
                        key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                        key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                        if (sizeKb > 0) key.SetValue("EstimatedSize", (int)sizeKb, RegistryValueKind.DWord);
                    }
                }
            }
            if (report != null) report(100, "安裝完成");
        }

        public static void LaunchApp(string requestedDir)
        {
            string targetDir = string.IsNullOrEmpty(requestedDir) ? Util.DefaultInstallDir() : requestedDir;
            string exe = Path.Combine(Path.GetFullPath(targetDir), "啟動.exe");
            if (!File.Exists(exe)) throw new FileNotFoundException("找不到啟動程式。", exe);
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = exe;
            psi.WorkingDirectory = Path.GetDirectoryName(exe);
            psi.UseShellExecute = true;
            Process.Start(psi);
        }
    }

    static class Uninstaller
    {
        public static int Run(bool silent, bool removeData)
        {
            string dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            string exePath = Assembly.GetExecutingAssembly().Location;
            if (!silent)
            {
                if (MessageBox.Show("確定要卸載「趨勢交易分析工具」嗎？\n\n卸載前會先嘗試停止本機服務。", "趨勢交易分析工具 卸載", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK)
                    return 0;
                DialogResult dataAnswer = MessageBox.Show("是否要一併刪除模擬交易、警示與設定資料（data 資料夾）？\n\n選擇「否」會保留你的資料，方便日後重新安裝。", "趨勢交易分析工具 卸載", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
                removeData = dataAnswer == DialogResult.Yes;
            }
            Util.StopInstalledService(dir);
            Util.RemoveShortcuts();
            try { Registry.CurrentUser.DeleteSubKeyTree(InstallerEngine.RegistryKey, false); } catch { }
            try
            {
                foreach (string entry in Directory.GetFileSystemEntries(dir))
                {
                    if (Util.SamePath(entry, exePath)) continue;
                    string name = Path.GetFileName(entry);
                    if (!removeData && (string.Equals(name, "data", StringComparison.OrdinalIgnoreCase) || string.Equals(name, "logs", StringComparison.OrdinalIgnoreCase))) continue;
                    try
                    {
                        if (Directory.Exists(entry)) Directory.Delete(entry, true);
                        else File.Delete(entry);
                    }
                    catch { }
                }
            }
            catch { }
            ScheduleCleanup(dir, exePath, removeData);
            return 0;
        }

        static void ScheduleCleanup(string dir, string exePath, bool removeData)
        {
            try
            {
                string args = "/c ping 127.0.0.1 -n 3 >nul & del /f /q \"" + exePath + "\" >nul 2>nul & " +
                    (removeData ? "rmdir /s /q \"" + dir + "\"" : "rmdir \"" + dir + "\"") + " >nul 2>nul";
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "cmd.exe";
                psi.Arguments = args;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(psi);
            }
            catch { }
        }
    }

    public class SetupForm : Form
    {
        TextBox dirBox;
        Button browseButton, installButton, cancelButton;
        CheckBox desktopCheck, launchCheck;
        ProgressBar bar;
        Label statusLabel;
        BackgroundWorker worker;

        public SetupForm(string initialDir)
        {
            Text = "趨勢交易分析工具 安裝程式 " + BuildInfo.Version + " · Git " + BuildInfo.Git;
            Font = new Font("Microsoft JhengHei UI", 9F, FontStyle.Regular, GraphicsUnit.Point);
            ClientSize = new Size(560, 300);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            Label title = new Label();
            title.Text = "趨勢交易分析工具 " + BuildInfo.Version + " · Git " + BuildInfo.Git;
            title.Font = new Font(Font.FontFamily, 14F, FontStyle.Bold);
            title.AutoSize = true;
            title.Location = new Point(22, 18);
            Controls.Add(title);

            Label sub = new Label();
            sub.Text = "安裝到目前使用者目錄，不需要管理員權限。既有 data / logs 資料會保留。";
            sub.ForeColor = Color.DimGray;
            sub.AutoSize = true;
            sub.Location = new Point(24, 54);
            Controls.Add(sub);

            Label ver = new Label();
            ver.Text = "Git " + BuildInfo.Git + " · 建置 " + BuildInfo.BuiltAt;
            ver.ForeColor = Color.DimGray;
            ver.Font = new Font(Font.FontFamily, 8.5F, FontStyle.Regular);
            ver.AutoSize = true;
            ver.Location = new Point(24, 73);
            Controls.Add(ver);

            Label dirLabel = new Label();
            dirLabel.Text = "安裝位置：";
            dirLabel.AutoSize = true;
            dirLabel.Location = new Point(24, 92);
            Controls.Add(dirLabel);

            dirBox = new TextBox();
            dirBox.Location = new Point(100, 88);
            dirBox.Size = new Size(350, 26);
            dirBox.Text = string.IsNullOrEmpty(initialDir) ? Util.DefaultInstallDir() : initialDir;
            Controls.Add(dirBox);

            browseButton = new Button();
            browseButton.Text = "瀏覽…";
            browseButton.Location = new Point(458, 86);
            browseButton.Size = new Size(78, 28);
            browseButton.Click += delegate
            {
                using (FolderBrowserDialog dlg = new FolderBrowserDialog())
                {
                    dlg.Description = "選擇安裝資料夾";
                    dlg.ShowNewFolderButton = true;
                    try
                    {
                        string current = Path.GetFullPath(dirBox.Text.Trim());
                        string parent = Path.GetDirectoryName(current);
                        if (!string.IsNullOrEmpty(parent) && Directory.Exists(parent)) dlg.SelectedPath = parent;
                    }
                    catch { }
                    if (dlg.ShowDialog(this) == DialogResult.OK) dirBox.Text = Path.Combine(dlg.SelectedPath, "趨勢交易分析工具");
                }
            };
            Controls.Add(browseButton);

            desktopCheck = new CheckBox();
            desktopCheck.Text = "建立桌面捷徑";
            desktopCheck.Checked = true;
            desktopCheck.AutoSize = true;
            desktopCheck.Location = new Point(100, 130);
            Controls.Add(desktopCheck);

            launchCheck = new CheckBox();
            launchCheck.Text = "安裝完成後立即啟動";
            launchCheck.Checked = true;
            launchCheck.AutoSize = true;
            launchCheck.Location = new Point(260, 130);
            Controls.Add(launchCheck);

            bar = new ProgressBar();
            bar.Location = new Point(24, 172);
            bar.Size = new Size(512, 20);
            bar.Minimum = 0;
            bar.Maximum = 100;
            Controls.Add(bar);

            statusLabel = new Label();
            statusLabel.Text = "準備安裝";
            statusLabel.AutoEllipsis = true;
            statusLabel.Location = new Point(24, 198);
            statusLabel.Size = new Size(512, 22);
            Controls.Add(statusLabel);

            installButton = new Button();
            installButton.Text = "安裝";
            installButton.Location = new Point(370, 244);
            installButton.Size = new Size(78, 32);
            installButton.Click += OnInstallClick;
            Controls.Add(installButton);

            cancelButton = new Button();
            cancelButton.Text = "取消";
            cancelButton.Location = new Point(458, 244);
            cancelButton.Size = new Size(78, 32);
            cancelButton.DialogResult = DialogResult.Cancel;
            Controls.Add(cancelButton);
            AcceptButton = installButton;
            CancelButton = cancelButton;
        }

        void OnInstallClick(object sender, EventArgs e)
        {
            string dir;
            try
            {
                dir = Path.GetFullPath(dirBox.Text.Trim().Trim('"')).TrimEnd('\\');
            }
            catch
            {
                MessageBox.Show(this, "安裝路徑無效。", "趨勢交易分析工具", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (dir.Length <= 3)
            {
                MessageBox.Show(this, "請選擇有效的安裝資料夾。", "趨勢交易分析工具", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            SetBusy(true);
            bool createDesktop = desktopCheck.Checked;
            worker = new BackgroundWorker();
            worker.WorkerReportsProgress = true;
            worker.DoWork += delegate(object s, DoWorkEventArgs args)
            {
                try
                {
                    InstallerEngine.Install(dir, createDesktop, true, true, delegate(int pct, string msg)
                    {
                        worker.ReportProgress(Math.Max(0, Math.Min(100, pct)), msg);
                    });
                }
                catch (Exception ex)
                {
                    args.Result = ex;
                }
            };
            worker.ProgressChanged += delegate(object s, ProgressChangedEventArgs args)
            {
                bar.Value = args.ProgressPercentage;
                if (args.UserState != null) statusLabel.Text = args.UserState.ToString();
            };
            worker.RunWorkerCompleted += delegate(object s, RunWorkerCompletedEventArgs args)
            {
                SetBusy(false);
                if (args.Result is Exception)
                {
                    Exception ex = (Exception)args.Result;
                    statusLabel.Text = "安裝失敗";
                    MessageBox.Show(this, "安裝失敗：" + ex.Message, "趨勢交易分析工具 安裝失敗", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return;
                }
                if (launchCheck.Checked)
                {
                    try { InstallerEngine.LaunchApp(dir); } catch { }
                }
                MessageBox.Show(this, "「趨勢交易分析工具」已安裝完成。\n\n安裝位置：" + dir + "\n桌面捷徑與開始功能表捷徑已建立。", "安裝完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
                Close();
            };
            worker.RunWorkerAsync();
        }

        void SetBusy(bool busy)
        {
            installButton.Enabled = !busy;
            browseButton.Enabled = !busy;
            dirBox.Enabled = !busy;
            desktopCheck.Enabled = !busy;
            launchCheck.Enabled = !busy;
        }
    }
}
