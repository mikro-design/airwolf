# Contributing to Airwolf

Thanks for helping. Bug reports with a build, a receiver and steps to reproduce are the most useful contribution; see the issue templates. Security problems go through `SECURITY.md`, not public issues.

## Setting up

`docs/development.md` lists the prerequisites per platform (Node.js 24, CMake, a C++17 compiler, libhackrf and the decoder's build dependencies) and how to build the native workers. `npm run native:deps` builds the pinned Wireshark libraries once; it takes several minutes and needs network access.

## Before opening a pull request

Pull requests do not start CI: the four-platform build runs only for release tags. Run the checks that cover your change locally and say in the pull request which ones you ran.

```sh
npm run format:check
npm run native:format:check   # after native changes; npm run native:format fixes them
npm run lint
npm run typecheck
npm test                      # unit tests
npm run native:test           # after native changes
npm run test:ui -- --workers=1
npm run build && npm run test:desktop
```

After changing native parsing or buffer handling, also run `npm run native:sanitize` (AddressSanitizer and UndefinedBehaviorSanitizer, about 25 minutes on an M-series Mac) and `npm run native:tidy` (clang-tidy, about 6 minutes; needs `brew install llvm` on macOS).

The native format check needs clang-format 23, from `brew install llvm` or `pip install clang-format==23.1.5`, which is what CI uses. The script refuses other major versions, because they lay out some code differently.

## What a change should include

- Tests for the behaviour it adds or fixes: unit tests in `tests/`, native tests in `native/tests`, UI tests in `tests/ui`, desktop tests in `tests/desktop`.
- Documentation updates where users see the change (`docs/user-guide.md`) and an entry under **Unreleased** in `CHANGELOG.md`.
- Honest validation claims. Say whether a decoder change was checked with generated signals, public recordings or real air, and on which receiver. `docs/native-validation.md` records the evidence.
- Colours from the palette at the top of `src/styles/1-base.css`, as `var(--name)`; `tests/palette.test.ts` rejects colour literals elsewhere. Add a palette entry only when no existing shade is close.
- No captures of other people's traffic in commits. Generated fixtures, or recordings you made of your own devices, are fine when their provenance is recorded.

## Licensing

Airwolf's own code is BSD-3-Clause (`LICENSE`); start new source files with `// SPDX-License-Identifier: BSD-3-Clause`. Code adapted from another project keeps its license and must be listed in `THIRD_PARTY_NOTICES.md`. By contributing you agree your contribution is licensed under the same terms as the file it changes.
