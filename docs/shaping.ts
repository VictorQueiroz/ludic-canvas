// Returns undefined when the module or the font is unavailable. Keep the atlas for that case.
export async function loadShaper(font: string) {
  try {
    const response = await fetch(font);
    if (!response.ok) throw new Error(`Font HTTP ${response.status}`);
    const { createShaper } = await import('ludic-canvas/shaping');
    return await createShaper(await response.arrayBuffer());
  } catch (error) {
    console.warn('Shaping unavailable', error);
    return undefined;
  }
}
