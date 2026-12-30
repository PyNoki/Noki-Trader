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
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace TradeDashboard {
    internal static class Program {
        [STAThread]
        public static void Main(string[] args) {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            bool running = false;
            bool test = args.Length == 1 && args[0] == "--test-host";
            try {
                if (!test && Releases.HandleUpdate(args)) return;
                bool first;
                using (var single = new Mutex(true, @"Local\NokiTrader-Desktop-0B91BE",out first))
                using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\NokiTrader-Open-0B91BE")) {
                    if (!first) { if(!test) show.Set(); else Environment.ExitCode=2; return; }
                    using (var app = new Trader(test)) {
                        var signal = ThreadPool.RegisterWaitForSingleObject(show,delegate(object data, bool timedOut) {
                            if(!test) app.RequestOpen();
                        },null,Timeout.Infinite,false);
                        try {
                            if (!test) Releases.ConfirmStartup(args);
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
    }

    internal sealed class Trader : ApplicationContext {
        readonly Control ui = new Control();
        readonly string folder, firefoxFolder, version, proof, channel;
        readonly bool test;
        readonly Loopback server;
        readonly NotifyIcon icon;
        readonly ContextMenuStrip menu;
        bool disposed;
        readonly Dictionary<string,byte[]> resources = new Dictionary<string,byte[]>(StringComparer.Ordinal);
        volatile Releases.Release available;
        volatile string status="idle", error="";
        readonly Icon artwork;

        public Trader(bool testing) {
            test=testing;
            IntPtr handle=ui.Handle;
            version=Assembly.GetExecutingAssembly().GetName().Version.ToString(3);
            folder=Path.Combine(test?Path.Combine(Path.GetTempPath(),"NokiTrader-Test-"+Process.GetCurrentProcess().Id):
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"NokiTrader"),"Connector");
            firefoxFolder=Path.Combine(Path.GetDirectoryName(folder),"Firefox");
            var bytes=new byte[32];
            using (var rng=RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            proof=BitConverter.ToString(bytes).Replace("-","").ToLowerInvariant();
            using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            using(var zip=new ZipArchive(stream,ZipArchiveMode.Read)) {
                foreach(var entry in zip.Entries) {
                    var name=entry.FullName.Replace('\\','/');
                    if(name.Contains("..")||name.StartsWith("/")||name.Contains(":")||name.EndsWith("/")) throw new InvalidDataException("Invalid embedded file name.");
                    using(var src=entry.Open())
                    using(var dest=new MemoryStream()) {src.CopyTo(dest); resources.Add(name,dest.ToArray());}
                }
            }
            channel=Encoding.UTF8.GetString(resources["channel.json"]).TrimStart('\uFEFF');
            var web=new Dictionary<string,byte[]>(StringComparer.Ordinal);
            foreach(string name in new[]{"dashboard.html","desk.css","desk.js","links.js","engine.js","backup.js","updates.js","desktop-client.js","desktop-panel.js","update-panel.js","icons/mark-32.png","icons/mark-48.png","icons/mark-128.png"}) web.Add(name,resources[name]);
            server=new Loopback(web,Api);
            server.Start();
            try {
                InstallConnector(folder,"manifest.json");
                InstallConnector(firefoxFolder,"firefox-manifest.json");
                // Exercise the same menu and icon lifetime in the hidden test host.
                artwork=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                menu=new ContextMenuStrip();
                menu.Items.Add("Open Noki Trader",null,delegate {Open();});
                menu.Items.Add("Chrome and Edge connector",null,delegate {OpenFolder(folder);});
                menu.Items.Add("Firefox connector",null,delegate {OpenFolder(firefoxFolder);});
                menu.Items.Add("Check for updates",null,delegate {Check(true);});
                menu.Items.Add(new ToolStripSeparator());
                menu.Items.Add("Exit",null,delegate {ExitThread();});
                icon=new NotifyIcon {Icon=artwork,Text="Noki Trader "+version,ContextMenuStrip=menu,Visible=!test};
                icon.DoubleClick+=delegate {Open();};
                if(!test)Open();
            }catch {server.Dispose();throw;}
        }
        void InstallConnector(string path,string manifest){
            Directory.CreateDirectory(path);
            foreach(var item in resources){
                if(item.Key=="firefox-manifest.json")continue;
                var target=Path.Combine(path,item.Key);
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                Install(target,item.Key=="manifest.json"?resources[manifest]:item.Value);
            }
            Install(Path.Combine(path,"noki-install.json"),Encoding.UTF8.GetBytes(Json(new {proof=proof})));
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
        void Open(){Process.Start(new ProcessStartInfo(Loopback.Origin+"/"){UseShellExecute=true});}
        static void OpenFolder(string path){Process.Start(new ProcessStartInfo(path){UseShellExecute=true});}
        internal void RequestOpen(){if(!ui.IsDisposed)ui.BeginInvoke((Action)Open);}
        static string Json(object obj){return new JavaScriptSerializer().Serialize(obj);}
        string Api(string verb){
            if(verb=="proof")return Json(new{proof=proof});
            if(verb=="exit-test" && test) ui.BeginInvoke((Action)ExitThread);
            else if(verb=="folder" || verb=="firefoxFolder"){
                if(!test)OpenFolder(verb=="folder"?folder:firefoxFolder);
                return Json(new {ok=true});
            }
            else if(verb=="chrome" || verb=="edge" || verb=="firefox" || verb=="firefoxDashboard"){
                string launchError=BrowserSetup.Launch(verb,test);
                return Json(new {ok=launchError==null,error=launchError});
            }
            else if(verb=="check"&&!test) ui.BeginInvoke((Action)(()=>Check(false)));
            else if(verb=="update"&&!test) ui.BeginInvoke((Action)Apply);
            else if(verb!="state")return Json(new{error="Unknown command"});
            var item=available;
            return Json(new{version=version,folder=folder,firefoxFolder=firefoxFolder,status=status,error=error,latest=item==null?null:item.Version});
        }
        async void Check(bool notify) {
            if(status=="checking"||status=="updating")return;
            status="checking";error="";
            try {
                available=await Releases.CheckAsync(channel);
                status="checked";
                if(notify) {
                    if(available==null)MessageBox.Show("You have the latest version.","Noki Trader");
                    else Apply();
                }
            } catch(Exception ex) {
                error=ex.Message;status="error";
                if(notify)MessageBox.Show(error,"Noki Trader",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            }
        }
        async void Apply(){
            var item=available;
            if(item==null||status=="updating"||status=="checking")return;
            status="updating";error="";
            if(MessageBox.Show("Download and install Noki Trader "+item.Version+" from PyNoki/Noki-Trader?\n\nStop all searches first. Noki Trader will restart. Your presets stay in your browser profile.",
                "Noki Trader update",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes) {
                status="checked";return;
            }
            try {await Releases.StageAndLaunchAsync(item);ExitThread();}
            catch(Exception ex){error=ex.Message;status="error";MessageBox.Show(error,"Noki Trader update",MessageBoxButtons.OK,MessageBoxIcon.Warning);}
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
                if(artwork!=null)artwork.Dispose();
                ui.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
