import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {zipSync, unzipSync} from 'fflate';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const directory=path.join(root,'tmp','checkpoints');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sourceDirectories=new Set(['src','assets','deploy','scripts','tests','desktop']);
const manifestName='.checkpoint/manifest.json';
const privateEnvironment=name=>name.split('/').some(part=>part.startsWith('.env'))&&name!=='deploy/.env.example';

async function collect(folder=root){
 const entries={};
 for(const item of await fs.readdir(folder,{withFileTypes:true})){
  const filename=path.join(folder,item.name),relative=path.relative(root,filename).split(path.sep).join('/');
  if(item.isSymbolicLink())continue;
  if(item.isDirectory()){
   if(path.basename(folder)==='desktop'&&['bin','obj'].includes(item.name))continue;
   if(folder===root&&!sourceDirectories.has(item.name))continue;
   Object.assign(entries,await collect(filename));
  }else if(item.isFile()&&!privateEnvironment(relative)&&!(folder===root&&item.name.startsWith('tmp-'))){
   entries[relative]=new Uint8Array(await fs.readFile(filename));
  }
 }
 return entries;
}

function validate(bytes){
 const entries=unzipSync(bytes),manifest=JSON.parse(Buffer.from(entries[manifestName]||[]).toString());
 if(manifest.version!==1||!Array.isArray(manifest.files)||!manifest.files.length)throw new Error('Invalid checkpoint manifest');
 const names=new Set();
 for(const file of manifest.files){
  if(typeof file.name!=='string'||file.name.includes('\\')||file.name.includes(':')||path.posix.isAbsolute(file.name)||file.name.split('/').some(part=>!part||part==='.'||part==='..')||privateEnvironment(file.name))throw new Error('Unsafe checkpoint path');
  const target=path.resolve(root,...file.name.split('/'));
  if(!target.startsWith(root+path.sep))throw new Error('Checkpoint path outside workspace');
  if(names.has(file.name.toLowerCase()))throw new Error('Duplicate checkpoint entry');
  names.add(file.name.toLowerCase());
  if(!entries[file.name]||digest(entries[file.name])!==file.sha256)throw new Error('Checkpoint checksum mismatch: '+file.name);
 }
 if(Object.keys(entries).length!==manifest.files.length+1)throw new Error('Unexpected checkpoint contents');
 return {entries,manifest};
}

async function prune(filename){
 const kept=path.resolve(directory,filename);
 if(path.dirname(kept)!==directory||path.extname(kept)!=='.zip')throw new Error('Choose a zip inside tmp/checkpoints');
 validate(new Uint8Array(await fs.readFile(kept)));
 let removed=0;
 for(const item of await fs.readdir(directory,{withFileTypes:true})){
  if(!item.isFile()||!item.name.endsWith('.zip'))continue;
  const candidate=path.resolve(directory,item.name);
  if(path.dirname(candidate)!==directory)throw new Error('Backup path outside checkpoint directory');
  if(candidate!==kept){await fs.unlink(candidate);removed++;}
 }
 return removed;
}

async function create(label){
 const entries=await collect();
 const manifest={version:1,label,createdAt:new Date().toISOString(),scope:'Application source only; excludes secrets, installed dependencies and user library',files:Object.keys(entries).sort().map(name=>({name,sha256:digest(entries[name])}))};
 entries[manifestName]=new Uint8Array(Buffer.from(JSON.stringify(manifest,null,2)));
 const stamp=manifest.createdAt.replace(/[:.]/g,'-'),name=stamp+'-'+label.replace(/[^\p{L}\p{N}_-]/gu,'-')+'.zip';
 await fs.mkdir(directory,{recursive:true});
 const filename=path.join(directory,name);
 // Never remove a valid rollback point before the replacement has been verified.
 const temporary=filename+'.tmp';
 await fs.writeFile(temporary,zipSync(entries,{level:6}));
 validate(new Uint8Array(await fs.readFile(temporary)));
 await fs.rename(temporary,filename);
 validate(new Uint8Array(await fs.readFile(filename)));
 const removed=await prune(filename);
 console.log(JSON.stringify({filename,files:manifest.files.length,verified:true,removed}));
 return filename;
}

async function restore(filename){
 const archive=path.resolve(directory,filename);
 if(!archive.startsWith(directory+path.sep)||path.extname(archive)!=='.zip')throw new Error('Choose a zip inside tmp/checkpoints');
 const {entries,manifest}=validate(new Uint8Array(await fs.readFile(archive)));
 // Inspect every existing path component before writing; never follow symlinks.
 for(const file of manifest.files){
  let current=root;
  for(const part of file.name.split('/')){
   current=path.join(current,part);
   try{if((await fs.lstat(current)).isSymbolicLink())throw new Error('Refusing symbolic link: '+current);}
   catch(error){if(error.code!=='ENOENT')throw error;}
  }
 }
 const undo=await create('before-restore');
 for(const file of manifest.files){
  const target=path.resolve(root,...file.name.split('/'));
  await fs.mkdir(path.dirname(target),{recursive:true});
  await fs.writeFile(target,entries[file.name]);
 }
 for(const file of manifest.files)if(digest(await fs.readFile(path.resolve(root,...file.name.split('/'))))!==file.sha256)throw new Error('Restored checksum mismatch: '+file.name);
 console.log(JSON.stringify({restored:manifest.label,files:manifest.files.length,verified:true,undo,restart:'Restart the app after any running tasks finish'}));
}

const [action,label]=process.argv.slice(2);
if(action==='create')await create(label||'checkpoint');
else if(action==='restore'&&label)await restore(label);
else if(action==='prune'&&label)console.log(JSON.stringify({kept:path.resolve(directory,label),removed:await prune(label)}));
else if(action==='verify'&&label){const {manifest}=validate(new Uint8Array(await fs.readFile(path.resolve(directory,label))));console.log(JSON.stringify({label:manifest.label,files:manifest.files.length,verified:true}));}
else throw new Error('Usage: node scripts/checkpoint.mjs create <label> | verify <zip> | restore <zip> | prune <zip>');
