import path from 'node:path';
import {createHash,timingSafeEqual} from 'node:crypto';
export const libraryIdentity=directory=>createHash('sha256').update(process.platform==='win32'?path.resolve(directory).toLowerCase():path.resolve(directory)).digest('hex');
export function desktopAuthorized(request,token){if(!/^[a-f0-9]{64}$/.test(token||''))return false;const actual=Buffer.from(String(request.headers['x-textbook-desktop']||'')),expected=Buffer.from(token);return actual.length===expected.length&&timingSafeEqual(actual,expected);}
