import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {pdfFilename,pdfAssetAllowed,createPdfExporter} from '../src/server/pdf-export.mjs';

test('PDF filenames retain the knowledge point title and remove unsafe filename characters',()=>{
 assert.equal(pdfFilename('三次方程的 Cardano 公式'),'三次方程的 Cardano 公式.pdf');
 assert.equal(pdfFilename('证明：a/b\\c?\r\n'),'证明：a b c.pdf');
 assert.equal(pdfFilename('  语音的性质.pdf  '),'语音的性质.pdf');
 assert.equal(pdfFilename('CON'),'_CON.pdf');assert.equal(pdfFilename('...'),'知识点讲解.pdf');
 assert.equal(pdfFilename('语'.repeat(150)),'语'.repeat(120)+'.pdf');
});

test('PDF rendering can load only bundled local styles and fonts',()=>{
 const origin='http://127.0.0.1:4173';
 for(const path of ['/style.css','/katex.css','/type/noto-serif-sc/index.css','/type/noto-sans-sc/files/noto-sans-sc-chinese-simplified-wght-normal.woff2','/fonts/KaTeX_Main-Regular.woff2'])assert.equal(pdfAssetAllowed(origin+path,origin),true,path);
 for(const url of [origin+'/api/library',origin+'/api/ai/profiles',origin+'/.env','file:///C:/Users/private.txt','https://example.com/style.css','http://127.0.0.1:9999/style.css'])assert.equal(pdfAssetAllowed(url,origin),false,url);
 assert.equal(pdfAssetAllowed('http://localhost:4173/style.css',origin),true);
});

test('invalid export input never launches a renderer',async()=>{
 let launched=0;const render=createPdfExporter({launch:()=>{launched++;throw Error('Unexpected launch');}});
 await assert.rejects(render({html:'',origin:'http://127.0.0.1:4173'}),/无效/);
 await assert.rejects(render({html:'<p>test</p>',origin:'http://example.com'}),/地址无效/);
 const controller=new AbortController();controller.abort();await assert.rejects(render({html:'<p>test</p>',origin:'http://127.0.0.1:4173',signal:controller.signal}));
 assert.equal(launched,0);
});

test('renderer produces a real PDF, blocks scripts and private endpoints, and rejects concurrent exports',async t=>{
 const requests=[],server=createServer((req,res)=>{requests.push(req.url);res.writeHead(200,{'content-type':'text/css'}).end('body {font-family:serif}');});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close();});
 const origin='http://127.0.0.1:'+server.address().port,render=createPdfExporter();
 const pending=render({origin,html:'<!doctype html><html><head><link rel="stylesheet" href="'+origin+'/style.css"><link rel="stylesheet" href="'+origin+'/api/library"></head><body><h1>PDF export</h1><p>Selectable text</p><script>fetch("'+origin+'/api/ai/profiles")</script></body></html>'});
 await assert.rejects(render({origin,html:'<p>second</p>'}),{status:409});
 const pdf=await pending;assert.equal(pdf.subarray(0,5).toString(),'%PDF-');assert.ok(pdf.length>1000);assert.deepEqual(requests,['/style.css']);
});
