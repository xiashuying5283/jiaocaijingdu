import fs from 'node:fs/promises';
import {createCanvas,loadImage} from '@napi-rs/canvas';
const html=await fs.readFile(new URL('../src/client/index.html',import.meta.url),'utf8'),svg=html.match(/<svg class="brand-symbol"[\s\S]*?<\/svg>/)[0].replace('class="brand-symbol"','xmlns="http://www.w3.org/2000/svg"').replaceAll('currentColor','#f6f4e9');
const canvas=createCanvas(256,256),ctx=canvas.getContext('2d');ctx.fillStyle='#244d40';ctx.beginPath();ctx.roundRect(0,0,256,256,48);ctx.fill();ctx.drawImage(await loadImage(Buffer.from(svg)),14,14,228,228);
const png=canvas.toBuffer('image/png'),header=Buffer.alloc(22);header.writeUInt16LE(1,2);header.writeUInt16LE(1,4);header.writeUInt16LE(1,10);header.writeUInt16LE(32,12);header.writeUInt32LE(png.length,14);header.writeUInt32LE(22,18);await fs.writeFile(new URL('../desktop/TextbookReader.ico',import.meta.url),Buffer.concat([header,png]));
