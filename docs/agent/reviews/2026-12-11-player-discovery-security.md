# Player discovery security coverage — December 11, 2026

SDK 58.1.2 uses `@expo/fingerprint` 0.22.0, `tinyglobby` 0.2.17, and the reviewed `minimatch` 11.0.12 override. The independent Player lockfile contains no `glob` package. The previous test's `createRequire('glob')` silently selected the repository root's Glob 7.2.3, so its named API and cancellation assertions exercised an unrelated package.

The [discovery security tests](../../../scripts/player-glob-security.test.js) now reject dependency resolution outside Player's own `node_modules` and assert that the locked/installed closure contains no Glob. They retain the actual Expo iOS/Android project-discovery, Metro workspace filtering, fingerprint ignore ordering, and Windows minimatch fixtures. Sync/async discovery now exercises the installed tinyglobby API with its real brace/extglob/dotfile/case/no-match options. No unused dependency was added.

The resource tests preserve both protections against the actual installed contracts:

- Tinyglobby/fdir cancellation resolves the matches gathered before cancellation instead of rejecting. Aborting the first read must yield no matches, perform exactly one directory read, and schedule no later reads through the fixture's 64 leaf directories.
- Fingerprint's Path helper passes the explicit `optimizationLevel: 2, braceExpandMax: 64` options to Minimatch. A small pattern must compile eight rows; an excessive globstar-parent pattern must reject with the specific `RangeError`, within a five-second isolated child-process timeout. Matching must still work after rejection.

Before updating the tests, `node node_modules/vitest/vitest.mjs run scripts/player-glob-security.test.js --reporter=verbose` reproduced three failures and two passes. Afterward, that complete file plus [dependency compatibility fixtures](../../../player-app/src/config/dependencySecurityCompatibility.test.ts) passed all 10 tests across two files on Node 22.16.0. The root owner coordinates the final full verification. This update changes test coverage only; no product code, native package, release configuration, or dependency graph changed.
