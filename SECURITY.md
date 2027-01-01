# Security policy

## Supported versions

Only the newest release of [`ludic-canvas`](https://www.npmjs.com/package/ludic-canvas)
receives security fixes. A fix ships as a new release, not as a patch to an older
one. Before you report, check whether the newest version still has the problem:

```sh
npm view ludic-canvas version
```

## Report a vulnerability

Report it in private: open
[a new advisory](https://github.com/VictorQueiroz/ludic-canvas/security/advisories/new)
on GitHub. Please don't open a public issue, discussion or pull request for it.

Include what you can of:

- the package version, and the browser and operating system;
- what an attacker controls, and what they gain;
- the smallest page, font, image or other input that shows the problem;
- a fix or workaround, if you know one.

Leave out passwords, tokens and other people's data.

The maintainer replies in the advisory and can develop the fix there with you
before it is public. Once a fixed version is on npm, the advisory is published. It
credits you, unless you ask it not to.

## What counts

- The published package: its JavaScript, WebAssembly, workers and command-line tool.
- The documentation site and the example projects in this repository.
- The workflows that build and publish the package.

Report a problem in a dependency to its own maintainers. Report it here as well if
Ludic Canvas makes it exploitable.

An ordinary bug without a security effect belongs in the
[issues](https://github.com/VictorQueiroz/ludic-canvas/issues).
