// The OpenGL ES library that the compositor's tests draw with.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const webCore = '/System/Library/Frameworks/WebKit.framework/Versions/A/Frameworks/WebCore.framework';
const angle = resolve(import.meta.dirname, '../../.toolchain/angle');

/** The ANGLE of WebKit on macOS, the one angle.sh fetches on Windows, and Mesa on Linux. EGL names
 * another library, and GLES its second file if it has one. */
export function graphics(): { egl: string; gles: string } {
  if (process.env.EGL) return { egl: process.env.EGL, gles: process.env.GLES ?? process.env.EGL };
  if (process.platform === 'darwin') {
    const library = `${webCore}/Versions/A/Frameworks/libANGLE-shared.dylib`;
    return { egl: library, gles: library };
  }
  if (process.platform === 'linux') return { egl: 'libEGL.so.1', gles: 'libGLESv2.so.2' };
  const egl = join(angle, 'libEGL.dll');
  if (existsSync(egl)) return { egl, gles: join(angle, 'libGLESv2.dll') };
  throw new Error('Found no OpenGL ES library. Run tools/compositor/angle.sh, or set EGL and GLES.');
}
