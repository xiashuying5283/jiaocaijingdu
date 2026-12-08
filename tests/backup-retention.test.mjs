import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,copyFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {rememberBackup,rememberOutline,retainLatestBackups} from '../src/shared/state-patch.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const scratch=path.join(root,'tmp');
async function sandbox(run){
  const folder=await mkdtemp(path.join(scratch,'backup-retention-test-'));
  try{return await run(folder);}finally{
    if(path.dirname(path.resolve(folder))!==scratch)throw Error('Unsafe test cleanup');
    await rm(folder,{recursive:true,force:true});
  }
}

test('rolling records retain the latest version and do not accumulate nested backups',()=>{
  const owner={history:[{text:'first'},{text:'second'}]},current={lessons:[{text:'third',explanationHistory:{zh:[{text:'older'}]},annotations:[{text:'note'}]}]};
  rememberBackup(owner,'history',current);
  assert.equal(owner.history.length,1);assert.equal(owner.history[0].lessons[0].text,'third');
  assert.equal(owner.history[0].lessons[0].explanationHistory,undefined);
  assert.deepEqual(owner.history[0].lessons[0].annotations,[{text:'note'}]);
  assert(current.lessons[0].explanationHistory,'the live source must not be changed');
});

test('existing book backups are bounded while current notes, conversations and task checkpoints survive',()=>{
  const lecture={title:'Lesson',texts:{zh:'current'},annotations:[{id:'a'}],followups:{zh:[{answer:'one'},{answer:'two'}]},
    explanationHistory:{zh:[{text:'oldest'},{text:'previous'}],en:[{text:'English 1'},{text:'English 2'}]},
    explanationDraftHistory:{zh:[{draft:'old'},{draft:'latest'}]},
    explanationDrafts:{zh:{state:'drafting',draft:'stream',revisionHistory:[{round:1},{round:2}]}}};
  const chapter={title:'Chapter',lessons:[lecture],knowledgeDraft:{parts:[{saved:true}],units:[{title:'range'}]},
    knowledgeBackup:{lessons:[{text:'previous',explanationHistory:{zh:[{text:'nested'}]}}]},knowledgeHistory:[{lessons:[]}],
    unitStudyStates:{u:{history:[{lessons:['old']},{lessons:['latest']}],draftHistory:[{parts:[1]},{parts:[2]}],workingChapter:{lessons:[],knowledgeDraft:{parts:[1,2]}}}}};
  const book={chapters:[chapter],sourceUnits:['original'],previousChapters:[{title:'legacy'}],chaptersBeforeNormalization:[{title:'legacy2'}],
    outlineHistory:[{chapters:[{title:'old'}]},{chapters:[{title:'latest',knowledgeBackup:{lessons:[]}}]}],
    originalOutlineDraft:{plan:[{title:'confirmed'}]},outlineDraftHistory:[{draft:1},{draft:2}],
    readingHistory:[1,2,3],directoryParentHistory:[{parents:[1]},{parents:[2]}]};
  const checkpoint=structuredClone({current:lecture.explanationDrafts,knowledge:chapter.knowledgeDraft,working:chapter.unitStudyStates.u.workingChapter,outline:book.originalOutlineDraft});
  assert(retainLatestBackups(book)>0);
  assert.deepEqual(book.outlineHistory,[{chapters:[{title:'latest'}]}]);
  assert.equal(book.previousChapters,undefined);assert.equal(book.chaptersBeforeNormalization,undefined);assert.equal(chapter.knowledgeHistory,undefined);
  assert.equal(chapter.knowledgeBackup.lessons[0].explanationHistory,undefined);
  assert.deepEqual(lecture.explanationHistory,{zh:[{text:'previous'}],en:[{text:'English 2'}]});
  assert.equal(lecture.explanationDraftHistory.zh.length,1);assert.deepEqual(chapter.unitStudyStates.u.history,[{lessons:['latest']}]);
  assert.deepEqual({current:lecture.explanationDrafts,knowledge:chapter.knowledgeDraft,working:chapter.unitStudyStates.u.workingChapter,outline:book.originalOutlineDraft},checkpoint);
  assert.equal(lecture.followups.zh.length,2);assert.deepEqual(lecture.annotations,[{id:'a'}]);assert.deepEqual(book.readingHistory,[1,2,3]);assert.deepEqual(book.sourceUnits,['original']);
  assert.equal(retainLatestBackups(book),0,'cleanup is idempotent');
  rememberOutline(book,{at:10,chapters:[{title:'new rollback'}]});assert.equal(book.outlineHistory.length,1);assert.equal(book.outlineHistory[0].at,10);
});

test('code checkpoints rotate only after validation, and restore retains one usable undo snapshot',async()=>sandbox(async folder=>{
  await mkdir(path.join(folder,'scripts'));await copyFile(path.join(root,'scripts','checkpoint.mjs'),path.join(folder,'scripts','checkpoint.mjs'));
  const run=(...args)=>execFileSync(process.execPath,['scripts/checkpoint.mjs',...args],{cwd:folder,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
  await writeFile(path.join(folder,'app.js'),'first');run('create','first');
  await writeFile(path.join(folder,'app.js'),'second');const result=JSON.parse(run('create','second'));
  assert.equal(result.verified,true);assert.equal(result.removed,1);
  const directory=path.join(folder,'tmp','checkpoints'),archives=await readdir(directory);assert.equal(archives.length,1);
  await writeFile(path.join(directory,'broken.zip'),'broken');assert.throws(()=>run('prune','broken.zip'));
  assert((await readdir(directory)).includes(archives[0]),'bad replacement must not remove the valid backup');
  await writeFile(path.join(folder,'app.js'),'current');run('restore',archives[0]);
  assert.equal(await readFile(path.join(folder,'app.js'),'utf8'),'second');
  const after=await readdir(directory);assert.equal(after.length,1);assert(after[0].endsWith('-before-restore.zip'));
  assert.equal(JSON.parse(run('verify',after[0])).verified,true);
}));

test('encrypted storage enforces retention on writes and cleans existing records', {skip:process.platform!=='win32'},async()=>sandbox(async folder=>{
  const previous=process.env.TEXTBOOK_DATA_DIR;process.env.TEXTBOOK_DATA_DIR=path.join(folder,'library');
  let library;
  try{
    library=await import('../src/server/library.mjs?backup-retention-test');
    const book={id:'retention-test',chapters:[{title:'C',lessons:[{explanationHistory:{zh:[{text:'one'},{text:'two'}]}}]}]};
    await library.saveBook(book);assert.equal((await library.getBook(book.id)).chapters[0].lessons[0].explanationHistory.zh.length,1);
    await library.updateBook(book.id,latest=>latest.outlineHistory=[{chapters:[{title:'one'}]},{chapters:[{title:'two'}]}]);
    assert.deepEqual((await library.getBook(book.id)).outlineHistory,[{chapters:[{title:'two'}]}]);
    // Simulate data written by an older version, bypassing normal save boundaries.
    const legacy=await library.getBook(book.id);legacy.outlineHistory.push({chapters:[{title:'three'}]});
    await library.writeEncrypted('book',book.id,Buffer.from(JSON.stringify(legacy)));
    // Old encrypted files become the migration rollback set. Stale legacy
    // writes must never overwrite newer records after the format switch.
    assert.equal((await library.getBook(book.id)).outlineHistory[0].chapters[0].title,'two');
    assert.equal((await library.pruneBookBackups()).changed,0);assert.equal((await library.pruneBookBackups()).changed,0);
  }finally{library?.closeLibrary();if(previous===undefined)delete process.env.TEXTBOOK_DATA_DIR;else process.env.TEXTBOOK_DATA_DIR=previous;}
}));
