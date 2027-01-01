using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

#if UPDATE_TESTS
[assembly: AssemblyDescription("Noki Trader isolated update test")]
#endif

namespace TradeDashboard {
    internal static class Program {
        internal static readonly string Version = Assembly.GetExecutingAssembly().GetName().Version.ToString(3);

        [STAThread]
        public static void Main(string[] args) {
            if(FirefoxHost.Handle(args))return;
            if(args.Length==1 && args[0]=="--prepare-connector"){
                try {
                    bool first;
                    using(var single=new Mutex(true,@"Local\NokiTrader-Desktop-0B91BE",out first)){
                        if(!first) Environment.ExitCode=2;
                        else Trader.PrepareConnector();
                    }
                } catch(Exception){Environment.ExitCode=1;}
                return;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            bool running = false;
            bool test = args.Length == 1 && args[0] == "--test-host";
            try {
                if (args.Length > 0 && (args[0] == "--apply-update" || args[0] == "--resume-update")) {
                    RunInstaller(args);
                    return;
                }
                if (!test && Releases.HandleUpdate(args)) return;
#if UPDATE_TESTS
                test = true;
#endif
                bool first;
                using (var single = new Mutex(true, @"Local\NokiTrader-Desktop-0B91BE",out first))
                using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\NokiTrader-Open-0B91BE")) {
                    if (!first) { if(!test) show.Set(); else Environment.ExitCode=2; return; }
                    using (var app = new Trader(test,args)) {
                        var signal = ThreadPool.RegisterWaitForSingleObject(show,delegate(object data, bool timedOut) {
                            if(!test) app.RequestOpen();
                        },null,Timeout.Infinite,false);
                        try {
                            running=true;
                            Application.Run(app);
                        }
                        finally {signal.Unregister(null);}
                    }
                }
            } catch (Exception ex) {
                Environment.ExitCode=1;
                if(test || (args.Length>0 && args[0]=="--finish-update")) Console.Error.WriteLine(ex.ToString());
                else MessageBox.Show((running?"Noki Trader encountered an error.":"Noki Trader could not start.")+"\n\n"+ex.Message,"Noki Trader",MessageBoxButtons.OK,MessageBoxIcon.Error);
            }
        }

        // The installer has its own lifetime between the old and new tray icons.
        static void RunInstaller(string[] args) {
            using (var context = new ApplicationContext())
            using (var artwork = Icon.ExtractAssociatedIcon(Application.ExecutablePath))
            using (var panel = new TraderPanel(Version, artwork)) {
                IntPtr handle = panel.Handle;
                panel.BeginInvoke((Action)(async () => {
                    try {
                        await Task.Run(() => Releases.HandleUpdate(args, visible => panel.Invoke((Action)delegate {
                            if (!visible) { panel.Hide(); return; }
                            panel.Render("installing", null, null, -1);
#if !UPDATE_TESTS
                            panel.Present();
#endif
                        })));
                    } finally { context.ExitThread(); }
                }));
                Application.Run(context);
            }
        }
    }

    internal sealed class Trader : ApplicationContext {
        readonly Control ui = new Control();
        readonly string folder, firefoxFolder, proof, channel, startupFile;
        readonly bool test;
        readonly Loopback server;
        readonly NotifyIcon icon;
        readonly ContextMenuStrip menu;
        readonly TraderPanel panel;
        readonly Icon artwork;
        readonly ToolStripItem openDashboard, checkForUpdates, exit;
        readonly Dictionary<string,byte[]> resources;
        readonly ConnectorStatus connectors = new ConnectorStatus();
        volatile Releases.Release available;
        volatile string phase="starting", error="";
        volatile int percent=-1;
        volatile bool disposed, ready, dashboardRequested, startupCheck, startupConfigured;
        bool awaitChoice;
        bool Installing { get { return phase=="confirming" || phase=="downloading" || phase=="verifying" || phase=="installing"; } }

        static Dictionary<string,byte[]> ReadPayload(){
            var resources=new Dictionary<string,byte[]>(StringComparer.Ordinal);
            using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            using(var zip=new ZipArchive(stream,ZipArchiveMode.Read)) {
                foreach(var entry in zip.Entries) {
                    var name=entry.FullName.Replace('\\','/');
                    if(name.Contains("..")||name.StartsWith("/")||name.Contains(":")||name.EndsWith("/")) throw new InvalidDataException("Invalid embedded file name.");
                    using(var src=entry.Open())
                    using(var dest=new MemoryStream()) {src.CopyTo(dest); resources.Add(name,dest.ToArray());}
                }
            }
            return resources;
        }

        static string DataRoot {
            get {return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"NokiTrader");}
        }

        // PoeNoki calls this after a verified update, before a browser or the
        // dashboard starts. Do not issue a connection proof outside a session.
        internal static void PrepareConnector(){
            var assets=ReadPayload();
            InstallConnector(Path.Combine(DataRoot,"Connector"),"manifest.json",assets,null);
            InstallConnector(Path.Combine(DataRoot,"Firefox"),"firefox-manifest.json",assets,null);
        }

        public Trader(bool testing, string[] args) {
            test=testing;
            IntPtr handle=ui.Handle;
            folder=Path.Combine(test?Path.Combine(Path.GetTempPath(),"NokiTrader-Test-"+Process.GetCurrentProcess().Id):
                DataRoot,"Connector");
            firefoxFolder=Path.Combine(Path.GetDirectoryName(folder),"Firefox");
            var bytes=new byte[32];
            using (var rng=RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            proof=BitConverter.ToString(bytes).Replace("-","").ToLowerInvariant();
            resources=ReadPayload();
            channel=Encoding.UTF8.GetString(resources["channel.json"]).TrimStart('\uFEFF');
            var web=new Dictionary<string,byte[]>(StringComparer.Ordinal);
            foreach(string name in new[]{"dashboard.html","desk.css","desk.js","links.js","engine.js","backup.js","updates.js","desktop-client.js","desktop-panel.js","update-panel.js","icons/mark-32.png","icons/mark-48.png","icons/mark-128.png"}) web.Add(name,resources[name]);
            server=new Loopback(web,Api);
            startupFile=Path.Combine(Path.GetDirectoryName(folder),"startup-check.txt");
            startupConfigured=File.Exists(startupFile);
            startupCheck=true;
            try {if(startupConfigured)startupCheck=File.ReadAllText(startupFile).Trim()!="off";}
            catch(IOException) {startupCheck=false;}
            catch(UnauthorizedAccessException) {startupCheck=false;}
            artwork=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            panel=new TraderPanel(Program.Version,artwork);
            panel.SetStartupCheck(startupCheck);
            panel.StartupCheckChanged+=SetStartupCheck;
            panel.OpenRequested+=Open;
            panel.CheckRequested+=delegate {Check(false);};
            panel.InstallRequested+=delegate {Apply(false);};
            panel.TraySettingsRequested+=TraySettings;
            panel.FormClosed+=delegate {if(!disposed)ExitThread();};
            panel.VisibleChanged+=delegate {if(!panel.Visible && awaitChoice && !disposed)Open();};
            menu=new ContextMenuStrip();
            menu.Items.Add("Show Noki Trader",null,delegate {panel.Present();});
            openDashboard=menu.Items.Add("Open dashboard",null,delegate {Open();});
            checkForUpdates=menu.Items.Add("Check for updates",null,delegate {panel.Present();Check(false);});
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Chrome and Edge connector",null,delegate {if(ready)OpenFolder(folder);});
            menu.Items.Add("Firefox connector",null,delegate {if(ready)OpenFolder(firefoxFolder);});
            menu.Items.Add("Tray settings",null,delegate {TraySettings();});
            menu.Items.Add(new ToolStripSeparator());
            exit=menu.Items.Add("Exit",null,delegate {ExitThread();});
            icon=new NotifyIcon {Icon=artwork??SystemIcons.Application,Text="Noki Trader "+Program.Version,ContextMenuStrip=menu};
            icon.MouseClick+=delegate(object sender,MouseEventArgs e) {if(e.Button==MouseButtons.Left)panel.Present();};
            icon.MouseDoubleClick+=delegate(object sender,MouseEventArgs e) {if(e.Button==MouseButtons.Left)Open();};
            Render("starting");
            icon.Visible=!test;
            ui.BeginInvoke((Action)(()=>Start(args)));
        }

        void Post(Action action) {
            if(disposed)return;
            try {ui.BeginInvoke((Action)delegate {if(!disposed) action();});}
            catch(InvalidOperationException) {if(!disposed)throw;}
        }

        async void Start(string[] args) {
            bool finishing=Releases.Finishing(args,Application.ExecutablePath);
            if(!test)panel.Present();
            try {
                await Task.Run(()=>server.Start(seconds=>Post(()=>Render("waiting",
                    "The local dashboard port is busy. Retrying automatically ("+seconds+"s). Your browser will open when it’s ready."))));
                if(disposed)return;
                InstallConnector(folder,"manifest.json",resources,proof);
                InstallConnector(firefoxFolder,"firefox-manifest.json",resources,proof);
                ready=true;
                Render(finishing?"updated":"idle");
                if(finishing)Releases.ConfirmStartup(args);
            } catch(Exception ex) {
                if(disposed)return;
                server.Dispose();
                ready=false;
                Environment.ExitCode=1;
                if(test || finishing) {Console.Error.WriteLine(ex);ExitThread();return;}
                Render("blocked",ex.Message);
                panel.Present();
                return;
            }
            if(finishing)Open();
            else if(!test && startupCheck)Check(true);
            else if(!test)Open();
        }

        void Render(string state,string message="",int value=-1) {
            if(disposed)return;
            phase=state;
            percent=value;
            error=state=="error"||state=="blocked"?message:"";
            var item=available;
            openDashboard.Enabled=ready && !Installing;
            checkForUpdates.Enabled=openDashboard.Enabled && state!="checking";
            exit.Enabled=!Installing;
            icon.Text="Noki Trader "+Program.Version+" • "+(state=="blocked"?"Unable to start":Installing?"Updating":
                state=="waiting"?"Waiting for port":!ready?"Starting":state=="checking"?"Checking for updates":
                item!=null?"Update available":"Dashboard ready");
            panel.Render(state,item==null?null:item.Version,message,value);
        }
        static void InstallConnector(string path,string manifest,Dictionary<string,byte[]> resources,string proof){
            Directory.CreateDirectory(path);
            if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)
                throw new IOException("Use a local connector folder without links.");
            foreach(var item in resources){
                if(item.Key=="firefox-manifest.json"||item.Key=="manifest.json")continue;
                var target=Path.Combine(path,item.Key);
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                Install(target,item.Value);
            }
            Install(Path.Combine(path,"manifest.json"),resources[manifest]);
            if(proof!=null)Install(Path.Combine(path,"noki-install.json"),Encoding.UTF8.GetBytes(Json(new {proof=proof})));
        }
        static void Install(string path,byte[] data) {
            if(File.Exists(path) && System.Linq.Enumerable.SequenceEqual(File.ReadAllBytes(path),data)) return;
            var temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
            try {
                File.WriteAllBytes(temp,data);
                if(File.Exists(path))File.Replace(temp,path,null);
                else File.Move(temp,path);
            }finally{if(File.Exists(temp))File.Delete(temp);}
        }
        void SetStartupCheck(bool value) {
            try {
                Install(startupFile,Encoding.UTF8.GetBytes(value?"on":"off"));
                startupCheck=value;
                startupConfigured=true;
            } catch(Exception ex) {
                Render("error","Could not save the startup preference. "+ex.Message);
                if(!test)panel.Present();
            }
            panel.SetStartupCheck(startupCheck);
        }

        void Open() {
            if(disposed || !ready || Installing)return;
            awaitChoice=false;
            try {
#if !UPDATE_TESTS
                if(test)return;
                Process.Start(new ProcessStartInfo(Loopback.Origin+"/"){UseShellExecute=true});
#endif
                dashboardRequested=true;
            } catch(Exception) {
                Render("idle","Open "+Loopback.Origin+"/ in your browser. Windows could not open it automatically.");
                panel.Present();
            }
        }

        static void OpenFolder(string path) {
            try {Process.Start(new ProcessStartInfo(path){UseShellExecute=true});}
            catch(Exception ex) {MessageBox.Show(ex.Message,"Noki Trader",MessageBoxButtons.OK,MessageBoxIcon.Warning);}
        }
        static void TraySettings(){OpenFolder("ms-settings:taskbar");}
        internal void RequestOpen(){
            Post(()=>{panel.Present();if(phase!="checking")Open();});
        }

        static string Json(object obj){return new JavaScriptSerializer().Serialize(obj);}

        // A report means that an open dashboard recently heard from its browser
        // connector. A missing report is not proof that the extension is absent.
        sealed class ConnectorStatus {
            sealed class Report {
                public string Version;
                public bool Busy, Persistent;
                public long At;
            }
            readonly Stopwatch clock=Stopwatch.StartNew();
            readonly Dictionary<string,Report> reports=new Dictionary<string,Report>();

            public string Receive(string verb) {
                var match=System.Text.RegularExpressions.Regex.Match(verb,
                    @"\Alink-(chrome|edge|firefox)-([0-9]{1,5}_[0-9]{1,5}_[0-9]{1,5})-(busy|idle)(-signed)?\z");
                if(!match.Success || (match.Groups[4].Success && match.Groups[1].Value!="firefox"))return null;
                string version=match.Groups[2].Value.Replace('_','.');
                Version parsed;
                if(!Version.TryParse(version,out parsed) || parsed.ToString()!=version ||
                   parsed.Major>65534 || parsed.Minor>65534 || parsed.Build>65534)return null;
                lock(reports) {
                    reports[match.Groups[1].Value]=new Report {
                        Version=version, Busy=match.Groups[3].Value=="busy", Persistent=match.Groups[4].Success,
                        At=clock.ElapsedMilliseconds
                    };
                }
                return Json(new{ok=true,version=Program.Version});
            }

            public string Snapshot() {
                var links=new List<object>();
                lock(reports) {
                    foreach(string browser in new[]{"chrome","edge","firefox"}) {
                        Report report;
                        if(!reports.TryGetValue(browser,out report))continue;
                        if(clock.ElapsedMilliseconds-report.At>=45000) {reports.Remove(browser);continue;}
                        if(browser=="firefox")
                            links.Add(new{browser=browser,version=report.Version,busy=report.Busy,persistent=report.Persistent});
                        else links.Add(new{browser=browser,version=report.Version,busy=report.Busy});
                    }
                }
                return Json(new{version=Program.Version,links=links});
            }
        }

        string Api(string verb){
            if(!ready)return null;
#if UPDATE_TESTS
            if(!dashboardRequested)return null;
#endif
            if(verb=="proof")return Json(new{proof=proof});
            if(verb=="connectors")return connectors.Snapshot();
            if(verb.StartsWith("link-",StringComparison.Ordinal))return connectors.Receive(verb);
            if(verb=="exit-test" && test) Post(ExitThread);
            else if(verb=="folder" || verb=="firefoxFolder"){
                if(!test)OpenFolder(verb=="folder"?folder:firefoxFolder);
                return Json(new {ok=true});
            }
            else if(verb=="chrome" || verb=="edge" || verb=="firefox" || verb=="firefoxDashboard"){
                string launchError=BrowserSetup.Launch(verb,test);
                return Json(new {ok=launchError==null,error=launchError});
            }
            else if(verb=="check"&&!test) Post(()=>Check(false));
            else if(verb=="update"&&!test) Post(()=>Apply(true));
            else if(verb=="startupOn"||verb=="startupOff") Post(()=>SetStartupCheck(verb=="startupOn"));
            else if(verb!="state")return Json(new{error="Unknown command"});
            var item=available;
            return Json(new{version=Program.Version,folder=folder,firefoxFolder=firefoxFolder,
                status=Installing?"updating":phase,phase=phase,percent=percent,error=error,latest=item==null?null:item.Version,
                startupCheck=startupCheck,startupConfigured=startupConfigured,dashboardRequested=dashboardRequested,
                trayVisible=icon.Visible});
        }

        async void Check(bool startup) {
            if(!ready || phase=="checking" || Installing)return;
            Render("checking");
            try {
                var release=await Releases.CheckAsync(channel,startup);
                if(disposed)return;
                available=release;
                Render("checked");
                if(startup && release!=null && !dashboardRequested) {
                    awaitChoice=true;
                    panel.Present();
                    return;
                }
            } catch(Exception ex) {
                if(disposed)return;
                Render("error",ex is OperationCanceledException?"Update check timed out. Try again later.":ex.Message);
            }
            if(startup && !dashboardRequested)Open();
        }

        async void Apply(bool fromDashboard){
            var item=available;
            if(!ready || item==null || Installing || phase=="checking")return;
            awaitChoice=false;
            if(fromDashboard)Render("confirming");
            panel.Present();
            if(fromDashboard && MessageBox.Show(panel,"Download and install Noki Trader "+item.Version+" from PyNoki/Noki-Trader?\n\nStop all searches first. Your dashboard will reopen after the update.",
                "Noki Trader update",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes) {
                Render("checked");return;
            }
            Render("downloading","",0);
            try {
                await Releases.StageAndLaunchAsync(item,(state,n)=>Post(()=>Render(state,"",n)));
                ExitThread();
            } catch(Exception ex){
                if(disposed)return;
                Render("error",ex.Message);
                panel.Present();
            }
        }
        protected override void Dispose(bool disposing){
            // WinForms disposes the context when the message loop exits. Main's
            // using block also disposes it, including when startup fails early.
            if(disposing && !disposed){
                disposed=true;
                server.Dispose();
                icon.Visible=false;
                icon.Dispose();
                menu.Dispose();
                panel.Dispose();
                if(artwork!=null)artwork.Dispose();
                ui.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
