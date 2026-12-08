import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';

// Resolve bundled resources from the source tree, independent of the launcher's
// working directory. The desktop wrapper and hosted workers share this layout.
export const projectRoot=resolve(fileURLToPath(new URL('../../',import.meta.url)));
export const projectPath=(...parts)=>join(projectRoot,...parts);
export const clientPath=(...parts)=>projectPath('src','client',...parts);
export const sharedPath=(...parts)=>projectPath('src','shared',...parts);
