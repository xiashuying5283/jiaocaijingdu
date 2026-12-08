import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {zipSync,unzipSync} from 'fflate';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),version=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8')).version;
if(!/^\d+\.\d+\.\d+$/.test(version))throw Error('版本号无效。');
const name='TextbookReader-Web-'+version,out=path.join(root,'output',name),archive=out+'.zip';
for(const target of [out,archive])try{await fs.access(target);throw Error('同版本网站包已存在，未覆盖。');}catch(e){if(e.code!=='ENOENT')throw e;}
const entries={};
// Keep the source tree intact. Root-level discovery used to flatten app code
// and could accidentally include a developer's unrelated temporary module.
for(const file of ['server.mjs','package.json','package-lock.json','compose.yaml','.dockerignore'])entries[file]=new Uint8Array(await fs.readFile(path.join(root,file)));
try{entries['README.md']=new Uint8Array(await fs.readFile(path.join(root,'README.md')));}catch(error){if(error.code!=='ENOENT')throw error;}
async function directory(relative){for(const item of await fs.readdir(path.join(root,relative),{withFileTypes:true})){
 if(item.isSymbolicLink())throw Error('部署包不接受目录链接。');
 const name=relative+'/'+item.name;if(item.isDirectory())await directory(name);else if(item.isFile()&&(!item.name.startsWith('.env')||name==='deploy/.env.example'))entries[name]=new Uint8Array(await fs.readFile(path.join(root,name)));
}}
for(const relative of ['src','assets','deploy'])await directory(relative);
const manifest={version,builtAt:new Date().toISOString(),files:Object.entries(entries).map(([name,bytes])=>({name,sha256:createHash('sha256').update(bytes).digest('hex')}))};
entries['build-info.json']=new TextEncoder().encode(JSON.stringify(manifest,null,2));
for(const file of ['server.mjs','src/server/server.mjs','src/server/web-server.mjs','src/server/web-auth.mjs','src/server/web-backends.mjs','src/server/encrypted-stream.mjs','src/server/pdf-import-child.mjs','src/server/pdf-import-process.mjs','src/server/resource-gate.mjs','src/shared/knowledge.js','src/shared/ai-contracts.js','src/shared/rules/textbook-rules.js','src/client/index.html','src/client/web-entry.js','src/client/account-client.js','src/client/account.css','src/client/login.html','src/client/login.js','compose.yaml','deploy/Dockerfile','deploy/Caddyfile','deploy/.env.example'])if(!entries[file])throw Error('部署包缺少 '+file);
for(const file of Object.keys(entries))if(/(?:^|\/)\.env(?:$|\.)/.test(file)&&file!=='deploy/.env.example'||/\.tbr$|\.sqlite(?:$|-)|master-key|server-key|node_modules\//.test(file))throw Error('部署包包含私有数据或平台依赖。');
const packed=zipSync(Object.fromEntries(Object.entries(entries).map(([file,bytes])=>[name+'/'+file,bytes])),{level:6});
const unpacked=unzipSync(packed);for(const {name:file,sha256}of manifest.files)if(createHash('sha256').update(unpacked[name+'/'+file]).digest('hex')!==sha256)throw Error('部署包校验失败 '+file);
await fs.mkdir(out,{recursive:true});for(const [file,bytes]of Object.entries(entries)){const destination=path.join(out,file);await fs.mkdir(path.dirname(destination),{recursive:true});await fs.writeFile(destination,bytes);}
await fs.writeFile(archive,packed,{flag:'wx'});console.log(JSON.stringify({version,folder:out,archive,files:manifest.files.length,archiveMiB:Math.round(packed.length/1024/1024*10)/10,privateData:false}));
