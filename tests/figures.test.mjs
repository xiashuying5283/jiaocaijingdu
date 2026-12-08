import test from 'node:test';
import assert from 'node:assert/strict';
import { sourcePages, validateFigureRegions, cropPdfRegion, insertFigureReferences, snapFigureBox, extractFigureRequests } from '../src/shared/figures.js';
import { buildExplanationPrompt } from '../src/shared/rules/textbook-rules.js';

const figure = { id: 'p31-f1', page: 31, box: [100, 200, 600, 400], caption: '单位圆', description: '单位圆上的三个点' };

test('deferred figure requests use real chapter pages and never leave internal markers in prose', () => {
  const result=extractFigureRequests('## 概念\n\n图形帮助理解。\n[[REQUEST_FIGURE:31]]\n[[REQUEST_FIGURE:31]]\n[[REQUEST_FIGURE:999]]',[31]);
  assert.deepEqual(result.pages,[31]);assert(!result.text.includes('REQUEST_FIGURE'));assert(result.text.includes('图形帮助理解。'));
  assert.deepEqual(extractFigureRequests('## 无需插图',[31]),{text:'## 无需插图',pages:[]});
  assert(!extractFigureRequests('图形\r\n[[REQUEST_FIGURE:31]]\r\n',[31]).text.includes('REQUEST_FIGURE'));
});

test('source pages deduplicate split source fragments and validate physical crop bounds', () => {
  assert.deepEqual(sourcePages(['〔PDF 第 31 页〕正文', '〔PDF 第 29 页〕正文', '〔PDF 第 31 页〕后续']), [29, 31]);
  assert.equal(validateFigureRegions({ figures: [figure] }, [31]).length, 1);
  assert.throws(() => validateFigureRegions({ figures: [figure] }, [29]), /页码/);
  assert.throws(() => validateFigureRegions({ figures: [{ ...figure, box: [600, 200, 100, 400] }] }, [31]), /范围/);
  assert.throws(() => validateFigureRegions({ figures: [{ ...figure, box: [0, 0, 1000, 1000] }] }, [31]), /范围/);
  assert.deepEqual(validateFigureRegions({ figures: [] }, [31]), []);
});

test('crop renders vector page content with a translated viewport and frees canvas memory', async () => {
  let options;
  let size;
  const canvas = { width: 0, height: 0, getContext: () => ({}), toDataURL: () => {
    size = [canvas.width, canvas.height];
    return 'data:image/png;base64,AA==';
  } };
  globalThis.document = { createElement: () => canvas };
  try {
    const page = {
      getViewport: ({ scale }) => ({ width: 1000 * scale, height: 2000 * scale }),
      render: value => { options = value; return { promise: Promise.resolve() }; },
    };
    assert.equal(await cropPdfRegion(page, figure.box), 'data:image/png;base64,AA==');
    assert.deepEqual(options.transform, [1, 0, 0, 1, -300, -1200]);
    assert.deepEqual(size, [1500, 1200]);
    assert.deepEqual([canvas.width, canvas.height], [0, 0]);
  } finally { delete globalThis.document; }
});

test('existing explanations receive only validated figure markers without rewriting prose', () => {
  const text = '## 定义\n\n原有讲解。\n\n后续内容。';
  const blocks = [{ text: '原有讲解。', end: text.indexOf('原有讲解。') + '原有讲解。'.length }];
  const placed = insertFigureReferences(text, blocks, { placements: [{ id: figure.id, after: 1 }] }, [figure]);
  assert.equal(placed.replace('\n\n[[TEXTBOOK_FIGURE:p31-f1]]\n\n', ''), text);
  assert.throws(() => insertFigureReferences(text, blocks, { placements: [{ id: 'fake', after: 1 }] }, [figure]), /编号/);
  assert.throws(() => insertFigureReferences(text, blocks, { placements: [{ id: figure.id, after: 2 }] }, [figure]), /位置/);
});

test('explanation prompt exposes only verified asset metadata', () => {
  const prompt = buildExplanationPrompt({ name: '教材' }, { title: '章', units: ['原文'] },
    { title: '概念', start: 1, end: 1 }, 'zh', [{ ...figure, dataUrl: 'PRIVATE_IMAGE_BYTES' }]);
  assert.match(prompt, /\[\[TEXTBOOK_FIGURE:p31-f1\]\]/);
  assert.doesNotMatch(prompt, /PRIVATE_IMAGE_BYTES/);
});

test('whitespace refinement restores the top labels and excludes a nearby body paragraph', () => {
  const width = 200, height = 200;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const ink = (left, top, right, bottom) => {
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      const index = (y * width + x) * 4;
      data[index] = data[index + 1] = data[index + 2] = 0;
    }
  };
  ink(60, 20, 100, 60);
  ink(70, 14, 80, 18);
  ink(10, 34, 55, 38);
  ink(5, 80, 190, 84);
  assert.deepEqual(snapFigureBox({ data, width, height }, [300, 200, 600, 450]), [35, 55, 520, 320]);
});

test('a composite figure keeps its lower subfigure instead of cropping to the largest panel',()=>{
 const width=200,height=200,data=new Uint8ClampedArray(width*height*4).fill(255);
 const ink=(left,top,right,bottom)=>{for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){const i=(y*width+x)*4;data[i]=data[i+1]=data[i+2]=0;}};
 ink(40,40,160,90);ink(50,120,150,150);ink(5,176,190,180);
 assert.deepEqual(snapFigureBox({data,width,height},[200,200,800,800]),[185,185,820,770]);
});
