// The OpenGL ES library that the compositor's tests draw with.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const webCore = '/System/Library/Frameworks/WebKit.framework/Versions/A/Frameworks/WebCore.framework';

/** The ANGLE of WebKit on macOS and of Firefox on Windows, and Mesa on Linux. EGL names
 * another library, and GLES its second file if it has one. */
export function graphics(): { egl: string; gles: string } {
  if (process.env.EGL) return { egl: process.env.EGL, gles: process.env.GLES ?? process.env.EGL };
  if (process.platform === 'darwin') {
    const angle = `${webCore}/Versions/A/Frameworks/libANGLE-shared.dylib`;
    return { egl: angle, gles: angle };
  }
  if (process.platform === 'linux') return { egl: 'libEGL.so.1', gles: 'libGLESv2.so.2' };
  // Chrome and Edge link theirs in, and the files beside Chromium are empty shells.
  const firefox = join(process.env.ProgramFiles ?? '', 'Mozilla Firefox');
  const egl = join(firefox, 'libEGL.dll');
  if (existsSync(egl)) return { egl, gles: join(firefox, 'libGLESv2.dll') };
  throw new Error('Found no OpenGL ES library. Install Firefox, or set EGL and GLES.');
}
