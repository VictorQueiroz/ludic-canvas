// The OpenGL ES library that the compositor's tests draw with.
import { globSync } from 'node:fs';
import { join } from 'node:path';

const webCore = '/System/Library/Frameworks/WebKit.framework/Versions/A/Frameworks/WebCore.framework';

/** The ANGLE of WebKit on macOS and of Chrome or Edge on Windows, and Mesa on Linux. EGL names another
 * library, and GLES its second file if it has one. */
export function graphics(): { egl: string; gles: string } {
  if (process.env.EGL) return { egl: process.env.EGL, gles: process.env.GLES ?? process.env.EGL };
  if (process.platform === 'darwin') {
    const angle = `${webCore}/Versions/A/Frameworks/libANGLE-shared.dylib`;
    return { egl: angle, gles: angle };
  }
  if (process.platform === 'linux') return { egl: 'libEGL.so.1', gles: 'libGLESv2.so.2' };
  for (const folder of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']])
    for (const browser of ['Google/Chrome', 'Microsoft/Edge']) {
      const cwd = join(folder ?? '', browser, 'Application');
      const egl = globSync('*/libEGL.dll', { cwd }).at(-1);
      if (folder && egl) return { egl: join(cwd, egl), gles: join(cwd, egl, '../libGLESv2.dll') };
    }
  throw new Error('Found no OpenGL ES library. Set EGL, and GLES if it is another file.');
}
