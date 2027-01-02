// Chromium draws in software unless LUDIC_GRAPHICS=metal asks for a Mac's own graphics.
const metal = process.env.LUDIC_GRAPHICS === 'metal';

export const webglArgs = [`--use-angle=${metal ? 'metal' : 'swiftshader'}`, '--enable-webgl', '--ignore-gpu-blocklist'];

export const webgpuArgs = [
  '--enable-unsafe-webgpu',
  `--use-angle=${metal ? 'metal' : 'swiftshader'}`,
  ...(metal ? [] : ['--use-vulkan=swiftshader', '--enable-features=Vulkan']),
  '--ignore-gpu-blocklist',
];
