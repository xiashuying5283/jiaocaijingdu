import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);

export async function chooseLibraryFolder(initial=''){
 if(process.platform==='win32'){
  const script=["$ProgressPreference='SilentlyContinue'",'[Console]::InputEncoding=New-Object System.Text.UTF8Encoding($false);[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)',"Add-Type -AssemblyName System.Windows.Forms",'$initial=[Console]::In.ReadToEnd()','$dialog=New-Object System.Windows.Forms.FolderBrowserDialog',"$dialog.Description='请选择或新建一个空文件夹，用于保存教材书库'",'$dialog.ShowNewFolderButton=$true','if(Test-Path -LiteralPath $initial -PathType Container){$dialog.SelectedPath=$initial}','$owner=New-Object System.Windows.Forms.Form','$owner.ShowInTaskbar=$false;$owner.TopMost=$true;$owner.Opacity=0;$owner.StartPosition=\'CenterScreen\';$owner.Width=1;$owner.Height=1','$owner.Show()',"try{if($dialog.ShowDialog($owner)-eq [System.Windows.Forms.DialogResult]::OK){[Console]::Write($dialog.SelectedPath)}}finally{$dialog.Dispose();$owner.Dispose()}"].join('\n');
  const child=execFile('powershell.exe',['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,encoding:'utf8',maxBuffer:65536});
  child.stdin.end(initial);
  const output=await new Promise((resolve,reject)=>{let stdout='';child.stdout.on('data',bytes=>stdout+=bytes);child.stderr.resume();child.once('error',reject);child.once('close',code=>code===0?resolve(stdout):reject(Error('无法打开文件夹选择器，请直接输入文件夹路径。')));});
  return output.trim()||null;
 }
 if(process.platform==='darwin'){
  try{const {stdout}=await run('osascript',['-e','POSIX path of (choose folder with prompt "请选择或新建一个空文件夹，用于保存教材书库")'],{encoding:'utf8'});return stdout.trim()||null;}catch(error){if(error.stderr?.includes('-128'))return null;throw error;}
 }
 throw Error('当前系统暂不支持选择文件夹，请直接输入完整路径。');
}
