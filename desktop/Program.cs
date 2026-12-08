using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace TextbookReader {
internal static class Program {
 internal static readonly JavaScriptSerializer Json=new JavaScriptSerializer { MaxJsonLength=16*1024*1024 };
 internal static readonly string Root=AppDomain.CurrentDomain.BaseDirectory;
 internal static string Smoke,Config,Profile,Version;
 internal static int ExitCode;
 [STAThread] static int Main(string[] args) {
  Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
  try {
   if(args.Length>0){if(args.Length!=2||args[0]!="--smoke-test"||!Path.IsPathRooted(args[1]))throw new Exception("启动参数无效。");Smoke=Path.GetFullPath(args[1]);Directory.CreateDirectory(Smoke);Environment.SetEnvironmentVariable("TEXTBOOK_CONFIG_DIR",Path.Combine(Smoke,"config"));Environment.SetEnvironmentVariable("TEXTBOOK_DATA_DIR",Path.Combine(Smoke,"library"));}
   Config=Environment.GetEnvironmentVariable("TEXTBOOK_CONFIG_DIR")??Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"TextbookReader");Profile=Path.Combine(Config,"WebView2");Directory.CreateDirectory(Config);
   Version=Convert.ToString(Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(Root,"package.json")))["version"]);
   string identity=Hash(WindowsIdentity.GetCurrent().User.Value+"|"+Path.GetFullPath(Config).ToLowerInvariant());bool first;
   using(var mutex=new Mutex(true,"Local\\TextbookReader-"+identity,out first))
   using(var wake=new EventWaitHandle(false,EventResetMode.AutoReset,"Local\\TextbookReader-Wake-"+identity)){
    if(!first){wake.Set();return 0;}
    try {using(var window=new ReaderWindow()){var registration=ThreadPool.RegisterWaitForSingleObject(wake,(_,__)=>{if(window.IsHandleCreated&&!window.IsDisposed)window.BeginInvoke((Action)window.Restore);},null,Timeout.Infinite,false);try{Application.Run(window);}finally{registration.Unregister(null);}}}
    finally{mutex.ReleaseMutex();}
   }
   return ExitCode;
  }catch(Exception error){if(Smoke!=null){File.WriteAllText(Path.Combine(Smoke,"failure.txt"),error.ToString());return 1;}MessageBox.Show(error.Message,"教材精读",MessageBoxButtons.OK,MessageBoxIcon.Error);return 1;}
 }
 internal static string Hash(string value){using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(value))).Replace("-","").ToLowerInvariant();}
 internal static bool Bool(Dictionary<string,object> value,string key){return value.TryGetValue(key,out object data)&&data is bool flag&&flag;}
 internal static void OpenLink(string url){if(Uri.TryCreate(url,UriKind.Absolute,out Uri parsed)&&(parsed.Scheme=="https"||parsed.Scheme=="http"))Process.Start(new ProcessStartInfo(parsed.AbsoluteUri){UseShellExecute=true});}
}

internal sealed class Backend:IDisposable {
 readonly HttpClient http=new HttpClient(new HttpClientHandler{UseProxy=false,UseCookies=true}){Timeout=TimeSpan.FromSeconds(5)};
 readonly string token;Process child;IntPtr job;bool stopped,disposed;
 internal string Origin {get;private set;}
 internal bool Owned=>child!=null;
 internal int ProcessId=>child?.Id??0;
 internal Backend(){byte[] random=new byte[32];using(var rng=RandomNumberGenerator.Create())rng.GetBytes(random);token=BitConverter.ToString(random).Replace("-","").ToLowerInvariant();int port=4173;string raw=Environment.GetEnvironmentVariable("TEXTBOOK_DESKTOP_PORT");if(raw!=null&&(!int.TryParse(raw,out port)||port<1024||port>65535))throw new Exception("桌面服务端口无效。");Origin="http://127.0.0.1:"+port;http.DefaultRequestHeaders.Add("X-Textbook-Desktop",token);}
 string LibraryDirectory(){string custom=Environment.GetEnvironmentVariable("TEXTBOOK_DATA_DIR");if(!string.IsNullOrWhiteSpace(custom))return Path.GetFullPath(custom);string config=Path.Combine(Program.Config,"storage-location.json");if(File.Exists(config)){var pointer=Program.Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(config));if(pointer.TryGetValue("directory",out object directory))return Convert.ToString(directory);}return Path.Combine(Program.Config,"library");}
 internal async Task<Dictionary<string,object>> Request(string route,string method="GET",object body=null){using(var request=new HttpRequestMessage(new HttpMethod(method),Origin+route)){if(body!=null)request.Content=new StringContent(Program.Json.Serialize(body),Encoding.UTF8,"application/json");using(var response=await http.SendAsync(request)){var result=Program.Json.Deserialize<Dictionary<string,object>>(await response.Content.ReadAsStringAsync());if(!response.IsSuccessStatusCode)throw new Exception(result.TryGetValue("error",out object error)?Convert.ToString(error):"本机服务暂不可用。");return result;}}}
 async Task<Dictionary<string,object>> Health(){try{return await Request("/api/health");}catch(HttpRequestException){return null;}catch(TaskCanceledException){return null;}}
 void Validate(Dictionary<string,object> health){if(Convert.ToString(health["app"])!="textbook-reader"||Convert.ToString(health["appVersion"])!=Program.Version)throw new Exception("检测到旧版或其他后台正在运行。请先在旧后台终端按 Ctrl+C 关闭，再重新打开教材精读。");string expected=Program.Hash(Path.GetFullPath(LibraryDirectory()).ToLowerInvariant());if(!health.TryGetValue("libraryId",out object id)||Convert.ToString(id)!=expected)throw new Exception("另一个书库正在使用同一端口。请关闭另一个教材精读后台后再打开。");}
 internal async Task Start(){
  var existing=await Health();if(disposed)throw new OperationCanceledException();if(existing!=null){Validate(existing);await http.GetAsync(Origin+"/");return;}
  string runtime=Path.Combine(Program.Root,"runtime","node.exe"),server=Path.Combine(Program.Root,"server.mjs");if(!File.Exists(runtime)||!File.Exists(server))throw new Exception("程序文件不完整。请完整解压安装包，不要单独移动 EXE。");
  var info=new ProcessStartInfo(runtime,"\""+server+"\""){WorkingDirectory=Program.Root,UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true,WindowStyle=ProcessWindowStyle.Hidden};info.EnvironmentVariables["PORT"]=new Uri(Origin).Port.ToString();info.EnvironmentVariables["TEXTBOOK_DESKTOP_TOKEN"]=token;
  job=Native.CreateKillJob();child=Process.Start(info);if(!Native.AssignProcessToJobObject(job,child.Handle))throw new Exception("无法关联桌面后台，请重新打开软件。");child.OutputDataReceived+=(_,__)=>{};child.ErrorDataReceived+=(_,__)=>{};child.BeginOutputReadLine();child.BeginErrorReadLine();
  for(int attempt=0;attempt<100;attempt++){if(disposed)throw new OperationCanceledException();if(child.HasExited)throw new Exception("本机后台启动失败。请检查书库磁盘是否已连接，以及程序目录是否完整。");var health=await Health();if(disposed)throw new OperationCanceledException();if(health!=null){Validate(health);await http.GetAsync(Origin+"/");return;}await Task.Delay(300);}
  throw new Exception("启动超时，请稍后重新打开软件。");
 }
 internal async Task<bool> Busy(){if(!Owned)return false;return Program.Bool(await Request("/api/desktop/status"),"busy");}
 internal async Task<bool> Stop(){if(!Owned||stopped)return true;try{await Request("/api/desktop/shutdown","POST",new{});}catch{if(!child.HasExited)return false;}for(int i=0;i<100&&!child.HasExited;i++)await Task.Delay(50);if(!child.HasExited)return false;stopped=true;return true;}
 public void Dispose(){disposed=true;http.Dispose();child?.Dispose();if(job!=IntPtr.Zero){Native.CloseHandle(job);job=IntPtr.Zero;}}
}

internal sealed class ReaderWindow:Form {
 readonly Backend backend=new Backend();readonly Label loading=new Label{Dock=DockStyle.Fill,Text="正在打开教材精读…",TextAlign=ContentAlignment.MiddleCenter,Font=new Font("Microsoft YaHei UI",13),ForeColor=Color.FromArgb(36,77,64),BackColor=Color.FromArgb(247,246,240)};
 internal readonly WebView2 Web=new WebView2{Dock=DockStyle.Fill,DefaultBackgroundColor=Color.FromArgb(247,246,240)};
 readonly List<PreviewWindow> previews=new List<PreviewWindow>();readonly NotifyIcon tray;CoreWebView2Environment environment;bool closing,allowClose,ready;int downloaded;
 internal ReaderWindow(){Text="教材精读";Size=new Size(1440,960);MinimumSize=new Size(900,650);StartPosition=FormStartPosition.CenterScreen;Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);Controls.Add(loading);tray=new NotifyIcon{Icon=Icon,Text="教材精读"};var menu=new ContextMenuStrip();menu.Items.Add("打开教材精读",null,(_,__)=>Restore());menu.Items.Add("退出",null,(_,__)=>Close());tray.ContextMenuStrip=menu;tray.DoubleClick+=(_,__)=>Restore();Shown+=async(_,__)=>await Initialize();FormClosing+=HandleClosing;FormClosed+=(_,__)=>{tray.Dispose();backend.Dispose();};if(Program.Smoke!=null){Opacity=0;ShowInTaskbar=false;}}
 internal void Restore(){Show();ShowInTaskbar=true;tray.Visible=false;if(WindowState==FormWindowState.Minimized)WindowState=FormWindowState.Normal;Activate();}
 async Task Initialize(){try{
   try{CoreWebView2Environment.GetAvailableBrowserVersionString();}catch(WebView2RuntimeNotFoundException){if(Program.Smoke!=null)throw;if(MessageBox.Show("需要 Microsoft WebView2 运行组件。是否打开微软官方页面下载？","教材精读",MessageBoxButtons.YesNo,MessageBoxIcon.Information)==DialogResult.Yes)Program.OpenLink("https://developer.microsoft.com/microsoft-edge/webview2/");allowClose=true;Close();return;}
   await backend.Start();if(IsDisposed)return;
   if(Program.Smoke!=null)await SeedSmoke();
   environment=await CoreWebView2Environment.CreateAsync(null,Program.Profile);Controls.Add(Web);Web.BringToFront();await Web.EnsureCoreWebView2Async(environment);Configure(Web.CoreWebView2,this);
   if(Program.Smoke!=null)await Web.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync("localStorage.setItem('selected-book','desktop-smoke');localStorage.setItem('workspace-preferences',JSON.stringify({startup:'reader',analyze:false}));");
   Web.CoreWebView2.NavigationCompleted+=(_,args)=>{if(args.IsSuccess)loading.Hide();};Web.CoreWebView2.ProcessFailed+=(_,__)=>{loading.Text="阅读窗口遇到问题，请关闭后重新打开软件。";loading.Show();loading.BringToFront();};Web.CoreWebView2.Navigate(backend.Origin);ready=true;
   if(Program.Smoke!=null)await SmokeTest();
  }catch(Exception error){if(IsDisposed)return;if(Program.Smoke!=null){File.WriteAllText(Path.Combine(Program.Smoke,"failure.txt"),error.ToString());Program.ExitCode=1;}else MessageBox.Show(this,error.Message,"教材精读",MessageBoxButtons.OK,MessageBoxIcon.Error);allowClose=true;Close();}}
 bool Internal(string raw){return Uri.TryCreate(raw,UriKind.Absolute,out Uri uri)&&uri.GetLeftPart(UriPartial.Authority)==backend.Origin;}
 void Configure(CoreWebView2 core,Form owner){
  core.Settings.AreDevToolsEnabled=false;core.Settings.IsStatusBarEnabled=false;core.Settings.AreDefaultContextMenusEnabled=false;core.Settings.AreHostObjectsAllowed=false;
  core.NavigationStarting+=(_,args)=>{if(args.Uri=="about:blank"||Internal(args.Uri)||args.Uri.StartsWith("blob:"+backend.Origin+"/",StringComparison.Ordinal))return;args.Cancel=true;if(Program.Smoke==null)Program.OpenLink(args.Uri);};
  core.NewWindowRequested+=async(_,args)=>{args.Handled=true;if(args.Uri!="about:blank"&&!Internal(args.Uri)){if(Program.Smoke==null)Program.OpenLink(args.Uri);return;}using(var deferral=args.GetDeferral()){PreviewWindow preview=null;try{preview=new PreviewWindow(this);previews.Add(preview);preview.FormClosed+=(_s,_e)=>previews.Remove(preview);preview.Show(this);await preview.Web.EnsureCoreWebView2Async(environment);Configure(preview.Web.CoreWebView2,preview);preview.Web.CoreWebView2.WindowCloseRequested+=(_s,_e)=>preview.Close();args.NewWindow=preview.Web.CoreWebView2;}catch{preview?.Close();}}};
  core.DownloadStarting+=(_,args)=>{var deferral=args.GetDeferral();SynchronizationContext.Current.Post(_=>{try{args.Handled=true;string filename=Path.GetFileName(args.ResultFilePath);if(string.IsNullOrWhiteSpace(filename))filename="知识点讲解.pdf";if(Program.Smoke!=null)args.ResultFilePath=Path.Combine(Program.Smoke,filename);else using(var save=new SaveFileDialog{Title="保存讲解 PDF",FileName=filename,Filter="PDF 文件 (*.pdf)|*.pdf|所有文件 (*.*)|*.*",OverwritePrompt=true}){if(save.ShowDialog(owner)!=DialogResult.OK){args.Cancel=true;return;}args.ResultFilePath=save.FileName;}args.DownloadOperation.StateChanged+=(_s,_e)=>{if(args.DownloadOperation.State==CoreWebView2DownloadState.Completed)downloaded++;};}catch{args.Cancel=true;}finally{deferral.Complete();}},null);};
 }
 async void HandleClosing(object sender,FormClosingEventArgs args){if(allowClose)return;args.Cancel=true;if(closing)return;closing=true;try{
   if(!ready){Hide();loading.Text="正在结束启动…";allowClose=true;Close();return;}
   await Web.CoreWebView2.ExecuteScriptAsync("window.__textbookDesktopSave='pending';window.dispatchEvent(new Event('textbook-desktop-save'))");await WaitScript(Web.CoreWebView2,"window.__textbookDesktopSave==='saved'",60);
   if(await backend.Busy()){var choice=MessageBox.Show(this,"后台任务还在进行。是否收起窗口，在后台继续？\n选择“否”将保留当前窗口。","教材精读",MessageBoxButtons.YesNo,MessageBoxIcon.Question);if(choice==DialogResult.Yes){Hide();ShowInTaskbar=false;tray.Visible=true;tray.ShowBalloonTip(3000,"教材精读","后台任务继续运行，双击托盘图标返回。",ToolTipIcon.Info);}return;}
   if(!await backend.Stop()){if(Program.Smoke!=null)throw new Exception("Owned backend did not stop");MessageBox.Show(this,"后台正在保存，请稍后再退出。","教材精读");return;}
   allowClose=true;Web.Dispose();Close();
  }catch(Exception error){if(Program.Smoke!=null){File.WriteAllText(Path.Combine(Program.Smoke,"failure.txt"),error.ToString());Program.ExitCode=1;allowClose=true;Close();}else MessageBox.Show(this,error.Message,"教材精读");}finally{closing=false;}}
 async Task SeedSmoke(){await backend.Request("/api/library","PUT",new {id="desktop-smoke",name="桌面验证教材",structureVersion=2,sectionDirectoryVersion="1.0.0",coverCheckedVersion="1.2.0",readingPosition=new{chapter=0,lesson=0},chapters=new[]{new{title="第一章",units=new[]{"定义与方法。"},lessons=new[]{new{title="桌面导出验证",start=1,end=1,texts=new{zh="## 定义与方法\n\n这是独立桌面窗口。公式 $x^2=1$。"}}}}}});}
 async Task WaitScript(CoreWebView2 core,string script,int attempts=200){for(int i=0;i<attempts;i++){if(await core.ExecuteScriptAsync(script)=="true")return;await Task.Delay(100);}throw new Exception("Desktop UI timed out: "+script);}
 async Task SmokeTest(){
  await WaitScript(Web.CoreWebView2,"!!document.querySelector('#lesson .katex')&&!document.querySelector('.app-rail').inert");
  using(var screenshot=File.Create(Path.Combine(Program.Smoke,"desktop.png")))await Web.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,screenshot);
  await Web.CoreWebView2.ExecuteScriptAsync("document.querySelector('#export-current').click()");for(int i=0;i<100&&previews.Count==0;i++)await Task.Delay(100);if(previews.Count==0)throw new Exception("Native PDF preview did not open");var preview=previews[0];await WaitScript(preview.Web.CoreWebView2,"!!document.querySelector('.pdf-preview-toolbar button.primary:not(:disabled)')");
  await preview.Web.CoreWebView2.ExecuteScriptAsync("document.querySelector('.pdf-preview-toolbar button.primary').click()");for(int i=0;i<600&&downloaded==0;i++)await Task.Delay(100);if(downloaded==0)throw new Exception("Native PDF download did not complete");string pdf=Path.Combine(Program.Smoke,"桌面导出验证.pdf");if(!File.Exists(pdf)||Encoding.ASCII.GetString(File.ReadAllBytes(pdf),0,5)!="%PDF-")throw new Exception("Invalid native PDF download");
  var storage=await backend.Request("/api/storage");File.WriteAllText(Path.Combine(Program.Smoke,"result.json"),Program.Json.Serialize(new{version=Program.Version,nativeWebView=true,formulaRendered=true,nativePreview=true,pdfDownload=true,suggestedFilename=true,backendPid=backend.ProcessId,libraryDirectory=storage["directory"],paidAiCalls=0,productionWrites=0}));foreach(var popup in previews.ToArray())popup.Close();Close();
 }
}
internal sealed class PreviewWindow:Form {internal readonly WebView2 Web=new WebView2{Dock=DockStyle.Fill};internal PreviewWindow(ReaderWindow owner){Text="讲解 PDF 预览";Size=new Size(1100,900);MinimumSize=new Size(650,500);StartPosition=FormStartPosition.CenterParent;Icon=owner.Icon;Controls.Add(Web);FormClosed+=(_,__)=>Web.Dispose();if(Program.Smoke!=null){Opacity=0;ShowInTaskbar=false;}}}
internal static class Native {
 [StructLayout(LayoutKind.Sequential)]struct BasicLimit{public long PerProcessUserTimeLimit,PerJobUserTimeLimit;public uint LimitFlags;public UIntPtr MinimumWorkingSetSize,MaximumWorkingSetSize;public uint ActiveProcessLimit;public long Affinity;public uint PriorityClass,SchedulingClass;}
 [StructLayout(LayoutKind.Sequential)]struct IoCounters{public ulong ReadOperationCount,WriteOperationCount,OtherOperationCount,ReadTransferCount,WriteTransferCount,OtherTransferCount;}
 [StructLayout(LayoutKind.Sequential)]struct ExtendedLimit{public BasicLimit Basic;public IoCounters Io;public UIntPtr ProcessMemoryLimit,JobMemoryLimit,PeakProcessMemoryUsed,PeakJobMemoryUsed;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern IntPtr CreateJobObject(IntPtr security,string name);
 [DllImport("kernel32.dll")]static extern bool SetInformationJobObject(IntPtr job,int kind,ref ExtendedLimit value,uint length);
 [DllImport("kernel32.dll")]internal static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll")]internal static extern bool CloseHandle(IntPtr handle);
 internal static IntPtr CreateKillJob(){var handle=CreateJobObject(IntPtr.Zero,null);var limit=new ExtendedLimit();limit.Basic.LimitFlags=0x2000;if(handle==IntPtr.Zero||!SetInformationJobObject(handle,9,ref limit,(uint)Marshal.SizeOf(limit))){if(handle!=IntPtr.Zero)CloseHandle(handle);throw new Exception("无法创建桌面后台进程组。");}return handle;}
}
}
