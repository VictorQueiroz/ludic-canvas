// What each packaged module imports. The compiler holds the adapters to these lists, and
// tests/wasm-imports.test.ts holds the modules to them. Nothing reads them at run time.
export const layoutImports = { env: ['lc_log', 'lcl_measure'] } as const;
export const engineImports = {} as const;
export const compositorImports = {
  gl: [
    ...['ActiveTexture', 'AttachShader', 'BindAttribLocation', 'BindBuffer', 'BindFramebuffer', 'BindTexture'],
    ...['BlendFunc', 'BufferData', 'CheckFramebufferStatus', 'Clear', 'ClearColor', 'CompileShader'],
    ...['CopyTexSubImage2D', 'CreateProgram', 'CreateShader', 'DeleteBuffers', 'DeleteFramebuffers'],
    ...['DeleteProgram', 'DeleteShader', 'DeleteTextures', 'Disable', 'DrawElements', 'Enable'],
    ...['EnableVertexAttribArray', 'FramebufferTexture2D', 'GenBuffers', 'GenFramebuffers', 'GenTextures'],
    ...['GetIntegerv', 'GetProgramiv', 'GetUniformLocation', 'LinkProgram', 'Scissor', 'ShaderSource'],
    ...['TexImage2D', 'TexParameteri', 'TexSubImage2D', 'Uniform1f', 'Uniform1i', 'Uniform2f', 'Uniform4f'],
    ...['UseProgram', 'VertexAttribPointer', 'Viewport'],
  ],
  surface: ['present', 'resize'],
} as const;

/** An object that supplies a list: nothing missing and nothing more. */
export type ImportsOf<List extends Record<string, readonly string[]>> = {
  [Module in keyof List]: Record<List[Module][number], (...values: number[]) => number | void>;
};
