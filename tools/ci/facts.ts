// What CI's own tools print about their work, read back as short facts for the report.

const patterns: [RegExp, (found: RegExpMatchArray) => string][] = [
  [/^Verified: (.+)$/gm, ([, what = '']) => what],
  [/^(Not checked): /gm, ([, what = '']) => what.toLowerCase()],
  [/^Finished in \S+ on (\d+) files with (\d+) rules/gm, ([, files, rules]) => `${files} files, ${rules} rules`],
  [/^clang-tidy: (\d+) translation units/gm, ([, units]) => `${units} translation units`],
  [/(\d+) behavioral checks each/g, ([, checks]) => `${checks} checks each in Hermes and WebAssembly`],
];

const color = /\u001b\[[0-9;]*m/g;

/** Notes a gate's output states about the work it did. */
export function facts(output: string): string[] {
  const text = output.replaceAll(color, '');
  return patterns.flatMap(([pattern, describe]) => [...text.matchAll(pattern)].map(describe));
}

/** CTest results in the order the script ran them. */
export function ctests(output: string): { passed: boolean; seconds: number }[] {
  return [...output.replaceAll(color, '').matchAll(/Test +#\d+: \S+ \.+ *(Passed|\*\*\*\S+) +([\d.]+) sec/g)].map(
    ([, result, seconds]) => ({ passed: result === 'Passed', seconds: Number(seconds) }),
  );
}
