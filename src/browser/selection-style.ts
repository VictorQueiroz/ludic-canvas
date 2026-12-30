import type { SelectionPlatform, TextSelectionOptions } from '../root.ts';

type Device = Pick<Navigator, 'userAgent' | 'maxTouchPoints'>;

function presentation({ userAgent, maxTouchPoints }: Device): SelectionPlatform {
  // iPad browsers can request desktop pages using a Macintosh user agent.
  if (/iPad|iPhone|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return 'ios';
  return /Android/.test(userAgent) ? 'android' : 'desktop';
}

const palettes = {
  ios: { color: 'rgba(0,122,255,0.28)', handleColor: '#007aff' },
  android: { color: 'rgba(26,115,232,0.32)', handleColor: '#1a73e8' },
  desktop: {},
} satisfies Record<SelectionPlatform, TextSelectionOptions>;

export function selectionStyle(
  config: boolean | TextSelectionOptions | undefined,
  device: Device,
): false | TextSelectionOptions {
  if (config === false) return false;
  const options = typeof config === 'object' ? config : {};
  const platform = options.platform ?? presentation(device);
  const style: TextSelectionOptions = { ...palettes[platform], platform };
  if (options.color !== undefined) style.color = options.color;
  if (options.handleColor !== undefined) style.handleColor = options.handleColor;
  return style;
}
