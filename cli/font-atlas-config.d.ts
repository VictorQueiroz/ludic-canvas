// Generated from font-atlas.schema.json by node tools/types/font-atlas.mjs. Do not edit.

export interface FontAtlasFont {
  /**
   * Unique face name and output filename stem; names are case-insensitive for collision checks. The name font-atlas-manifest is reserved, including case variants.
   */
  name: string;
  /**
   * Single-face TTF, OTF, WOFF or WOFF2 file, relative to this configuration file.
   */
  source: string;
  /**
   * Atlas pixels per em. Text fontSize is chosen separately at runtime.
   * @default 48
   */
  size?: number;
  /**
   * Distance range in atlas pixels.
   * @default 6
   */
  distanceRange?: number;
  /**
   * Override the configuration's charset expression for this font.
   */
  charset?: string;
  /**
   * Additional literal Unicode characters. Space and question mark are always included.
   */
  characters?: string;
  /**
   * Variable-font axis values, for example { wght: 600 }. Unknown axes fail generation.
   */
  variations?: Record<string, number>;
}

export interface FontAtlasConfig {
  $schema?: string;
  /**
   * Output directory, relative to this configuration file.
   */
  output: string;
  /**
   * Default msdf-atlas-gen Unicode charset expression.
   * @default "[0x20, 0x7E]"
   */
  charset?: string;
  fonts: FontAtlasFont[];
}
