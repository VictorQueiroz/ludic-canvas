#!/usr/bin/env node
// Writes the browser renderer's shaders to native/compositor/shaders.hpp, so both draw the same way.
//
//   node tools/compositor/shaders.ts           write the header
//   node tools/compositor/shaders.ts --check   fail if it is out of date
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { UiBatch } from '../../src/gfx/batch.ts';

const header = resolve(import.meta.dirname, '../../native/compositor/shaders.hpp');

/** The sources, as the renderer hands them to WebGL. */
export function shaders() {
  const found: string[] = [];
  const calls: Record<string, unknown> = {
    shaderSource: (_shader: unknown, source: string) => found.push(source),
    getShaderPrecisionFormat: () => ({ precision: 23 }),
    getExtension: () => null,
    getActiveUniform: () => null,
    getActiveAttrib: () => null,
    // Linked, with no attributes or uniforms to look up.
    getProgramParameter: (_program: unknown, name: unknown) => (name === 'linked' ? 1 : 0),
    getShaderParameter: () => 1,
  };
  const constants: Record<string, unknown> = { LINK_STATUS: 'linked' };
  const recorder = new Proxy(
    {},
    { get: (_target, name) => calls[String(name)] ?? constants[String(name)] ?? (() => ({})) },
  );
  Reflect.construct(UiBatch, [recorder]);
  const [vertex, fragment] = found;
  if (!vertex || !fragment) throw new Error('The batch did not compile two shaders');
  return { vertex, fragment };
}

if (import.meta.main) {
  const { vertex, fragment } = shaders();
  const text = `// Generated from src/gfx/batch.ts by tools/compositor/shaders.ts. Do not edit.
#pragma once

#include <string_view>

namespace lc::compositor::shaders {
constexpr std::string_view vertex = R"glsl(${vertex.trim()}
)glsl";

constexpr std::string_view fragment = R"glsl(${fragment.trim()}
)glsl";
} // namespace lc::compositor::shaders
`;
  if (!process.argv.includes('--check')) writeFileSync(header, text);
  else if (readFileSync(header, 'utf8').replaceAll('\r\n', '\n') !== text)
    throw new Error('native/compositor/shaders.hpp is out of date. Run `node tools/compositor/shaders.ts`.');
}
