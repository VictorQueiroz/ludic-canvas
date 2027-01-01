import { defaultAssets } from '../defaults.ts';
import type { FontSource } from '../platform/root-types.ts';
import { fetchBytes, throwIfAborted, type ResourceLimits } from '../resources.ts';
import { Font, validateFontMetrics, type AtlasJson } from './font.ts';
import type { TextureUploader } from './textures.ts';

export async function loadFontJson(
  url: string,
  options: { signal?: AbortSignal; maxBytes?: number } = {},
): Promise<AtlasJson> {
  const bytes = await fetchBytes(url, { ...options, label: 'Font metrics' });
  return validateFontMetrics(JSON.parse(new TextDecoder().decode(bytes)));
}

/** The bundled face without sources. */
export function fontSources(fonts: readonly FontSource[] | undefined): readonly FontSource[] {
  const sources = fonts ?? [{ name: 'default', atlas: defaultAssets.fontAtlas, metrics: defaultAssets.fontMetrics }];
  if (!sources.length || sources.length > 4) throw new Error('Provide between one and four font atlases');
  if (new Set(sources.map((font) => font.name)).size !== sources.length || sources.some((font) => !font.name))
    throw new Error('Font names must be nonempty and unique');
  return sources;
}

/** A downloaded face, kept to upload it again after a lost context. */
export interface LoadedFont {
  name: string;
  metrics: AtlasJson;
  blob: Blob;
}

export async function loadFonts(sources: readonly FontSource[], signal: AbortSignal, limits: Readonly<ResourceLimits>) {
  const loaded: LoadedFont[] = [];
  let fontBytes = 0;
  for (const source of sources) {
    const metrics = validateFontMetrics(
      structuredClone(
        typeof source.metrics === 'string'
          ? await loadFontJson(source.metrics, { signal, maxBytes: limits.maxBytes })
          : source.metrics,
      ),
    );
    fontBytes += metrics.atlas.width * metrics.atlas.height * 4;
    if (fontBytes > limits.maxFontBytes) throw new Error('Font atlases exceed resourceLimits.maxFontBytes');
    const bytes = await fetchBytes(source.atlas, { signal, maxBytes: limits.maxBytes, label: 'Font atlas' });
    loaded.push({ name: source.name, metrics, blob: new Blob([bytes]) });
  }
  return loaded;
}

/** `check` runs before each upload, and throws if there is nothing left to upload to. */
export async function uploadFonts(
  loaded: readonly LoadedFont[],
  uploader: TextureUploader,
  maxSize: number,
  check: () => void,
) {
  const created: Font[] = [];
  try {
    for (const [index, source] of loaded.entries()) {
      const bitmap = await createImageBitmap(source.blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      try {
        check();
        const texture = uploader.upload(bitmap, { premultiply: false, maxSize });
        try {
          created.push(new Font(source.name, index, source.metrics, texture));
        } catch (error) {
          uploader.release(texture.handle);
          throw error;
        }
      } finally {
        bitmap.close();
      }
    }
    return created;
  } catch (error) {
    for (const font of created) uploader.release(font.texture.handle);
    throw error;
  }
}

/** WebGL loses its context without an exception, so an upload has to ask first. */
export function checkContext(gl: WebGLRenderingContext | undefined, signal: AbortSignal) {
  throwIfAborted(signal);
  if (gl?.isContextLost()) throw new Error('WebGL context lost while loading fonts');
}
