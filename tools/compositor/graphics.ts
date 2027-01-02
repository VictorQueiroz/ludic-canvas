// The OpenGL ES library that the compositor's tests draw with.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { webkit } from '@playwright/test';

const angle = resolve(import.meta.dirname, '../../.toolchain/angle');
// What npm run native:angle builds, for the applications.
const built = resolve(import.meta.dirname, '../../.toolchain/native/angle');

/** ANGLE as npm run native:angle has built it, or else that of Playwright's WebKit on macOS and the one angle.sh
 * fetches on Windows. Linux has Mesa. EGL names another library, and GLES its second file if it has one. */
export function graphics(): { egl: string; gles: string } {
  if (process.env.EGL) return { egl: process.env.EGL, gles: process.env.GLES ?? process.env.EGL };
  const end = process.platform === 'darwin' ? 'dylib' : 'dll';
  const own = { egl: join(built, `libEGL.${end}`), gles: join(built, `libGLESv2.${end}`) };
  if (process.platform !== 'linux' && existsSync(own.egl) && existsSync(own.gles)) return own;
  if (process.platform === 'darwin') {
    // The system's own copy cannot give each root a display of its own on macOS 26.
    const library = join(dirname(webkit.executablePath()), 'libANGLE-shared.dylib');
    if (existsSync(library)) return { egl: library, gles: library };
    throw new Error('Found no OpenGL ES library. Run npx playwright install webkit, or set EGL and GLES.');
  }
  if (process.platform === 'linux') return { egl: 'libEGL.so.1', gles: 'libGLESv2.so.2' };
  const egl = join(angle, 'libEGL.dll');
  if (existsSync(egl)) return { egl, gles: join(angle, 'libGLESv2.dll') };
  throw new Error('Found no OpenGL ES library. Run tools/compositor/angle.sh, or set EGL and GLES.');
}
