import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const directory=process.argv[2],config=JSON.parse(await readFile(join(directory,'input.json'),'utf8'));
const mode=config.target.name;
process.on('message',async message=>{
 if(message.type==='cancel'){process.exit(0);}
 if(message.type==='ack'){
  if(mode==='failure'){process.send({type:'error',message:'fixture page failure',code:'PDF_IMPORT_FAILED'});return;}
  process.send({type:'complete'},()=>process.disconnect());
 }
});
if(mode==='memory')process.send({type:'heartbeat',rss:4*1024**3});
else if(mode==='idle')setInterval(()=>process.send({type:'heartbeat',rss:1024}),20);
else if(mode==='exit')process.exit(3);
else{
 process.send({type:'report',detail:'fixture safe state: '+!Object.hasOwn(config.target,'privateSetting')});
 const target={...config.target,importDraft:{pages:{1:'Saved fixture page'}},pdfTextOrigins:{1:{mode:'native'}}};
 await writeFile(join(directory,'checkpoint.json'),JSON.stringify(target));
 process.send({type:'progress',progress:{completed:1,total:2}});
 process.send({type:'checkpoint',sequence:1});
}
