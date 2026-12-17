# Tooling security patches — December 17, 2026

This change fixes the newly reported Vite critical advisory and compatible tooling findings while preserving the management renderer, native runtime dependency closure, public APIs and persisted/sync shapes. It does not publish a release or change the advisory policy, its December 18 deadline, or its allowed-advisory lists.

## Reviewed changes

| Boundary | Before | Selected | Evidence |
| --- | --- | --- | --- |
| Root Vite | 7.3.7 | 7.3.8; minimum `^7.3.8` | [Critical advisory](https://github.com/vitejs/vite/security/advisories/GHSA-p4f5-76q4-ffq7); exact installed/locked bundler pin retained in the artifact proof. |
| All four Node pins | 22.16.0 | 22.24.0 | Official portable Node checksum verified; npm stays 10.9.2. CI, release workflow, simulator workflow, EAS profiles and strict validators retain exact pins. Historical reports are unchanged. |
| EAS metadata/workflow/diff | AJV 8.11.0; YAML 2.6.0; Diff 7.0.0 | Scoped AJV 8.20.0; YAML 2.9.1; Diff 8.0.4 | Draft-06/schema-format errors, YAML merges/alias limits and line-diff chunks characterized before and after. |
| Tooling query/HTTP | QS 6.15.3; nested Gaxios 7.1.3 | QS 6.17.2; Gaxios 7.3.1 | Query encoding/prototype protection and loopback-only JSON/error handling characterized. Existing Gaxios 8.0.0 remains unchanged. |
| PubSub trace helper | OpenTelemetry Core 1.30.1 | PubSub-scoped 2.8.0 | Its only Core import is `W3CTraceContextPropagator`. The unchanged actual helper's disabled behavior and trace injection/extraction pass before and after. No PubSub service is contacted. |
| Optional native RE2 | 1.24.1 | 1.27.2 | Requires Node `^22.22.2`; seven native API cases pass on both versions under 22.24.0. Official ABI-127 binary matches the publisher's hash. |
| Web Semver | 6.3.1 / 7.8.5 | 6.3.2 / 7.8.6 | Bounded major-specific selectors; full Web fixture audit returns zero. |

The root package version remains `0.1.15`; release workflows own artifact version stamping. Root API/Player production dependency selections are unchanged. Root and Web installs used npm 10.9.2 with lifecycle scripts disabled. RE2's official installer was then invoked separately with only OS/public package metadata, no mirror/auth configuration, exact hash validation, and no compiler fallback. Electron 42.11.18's existing executable/path are unchanged.

## Tar stays bounded by actual caller

EAS's exact Tar 7.5.19 advances to **7.5.21**, fixing [GHSA-r292-9mhp-454m](https://github.com/advisories/GHSA-r292-9mhp-454m), affected `<=7.5.20`. Other existing root Tar 7.5.22 callers advance to **7.5.24**, fixing [GHSA-ph3c-p786-j4rp](https://github.com/advisories/GHSA-ph3c-p786-j4rp), affected `>=7.0.0 <7.5.24`.

A global 7.5.24 override was rejected: four advisory ranges begin at 7.5.22 and would newly include EAS's old 7.5.19 branch. The selected EAS-specific override avoids that exposure. Exact per-caller URL/range comparisons show no newly affected advisory range for EAS, app-builder-lib, Firebase Tools or existing node-gyp 12.4.0. Both selected versions pass all eight unchanged prefix/gzip/mode-hook/filter/strip/file/stream/traversal tests. Residual Tar 7 advisories remain visible.

RE2's upstream node-gyp 13.2.0 has its own Tar 8.1.9, rather than overriding an old caller. Its actual installer explicitly adopts Tar 8's awaited async-iterator input and drains the remaining download for checksum validation. Both unchanged installer branches pass synthetic loopback header/library installation with complete bytes, filtering, stripping and install-version checks; the same cases pass on the previous node-gyp 12 caller. This does not establish C++ compiler fallback on every supported host.

## Findings retained and rejected probes

The initial fresh full root audit was **1 critical / 2 high / 34 moderate / 1 low**. The final candidate audit is **0 critical / 5 high / 25 moderate / 0 low**. The five high aggregate labels are Tar, EAS, app-builder-lib, Firebase Tools and existing node-gyp 12.4.0. Exact origin comparison distinguishes aggregate propagation from affected per-caller paths; the candidate adds no advisory origin URL, while the unsafe global Tar proposal remains preserved as rejected evidence. The direct Tar 7 origin is still unresolved.

Tar 8.1.9 fails the unchanged old-caller archive tests. Independent gzip/tar header parsing confirms that `create({cwd, prefix, gzip, portable}, ['.'])` writes the directory without its files on this Windows host. Tar 8 also deliberately changes stream/callback interfaces. No compatibility shim or weakened content assertion was introduced.

The five ExcelJS Node-only Glob aggregate findings remain subject to the existing strict browser/artifact exclusion proof. Archiver 8 removes the callable CommonJS factory. Archiver 7 plus patched Glob fails ExcelJS 3's actual streaming writer; a stronger probe also exposes existing writer failures in the original closure. No unproven archive override was applied. Modern Glob changes Windows result separators; old callback consumers and Exegesis controller-key semantics require caller migration. ASAR 4 removes the default export consumed by Universal's ESM entry. `ts-deepmerge` 8 removes the default callable import used by EAS. These are incompatible direct substitutions, not justification for ignoring their findings.

## Verification and evidence

Before integration, the existing focused baseline passed 19 tests. Vite proof/browser tests passed 193; data APIs passed five before/after; actual telemetry helper passed before/after; selected Tar versions each passed eight unchanged cases; RE2 passed seven native cases before/after; actual node-gyp header installation passed two cases before/after. Eight focused cases are added to normal unit discovery in the [data](../../../scripts/tooling-data-compatibility.test.js), [trace](../../../scripts/tooling-telemetry-compatibility.test.js) and [native-header](../../../scripts/tooling-native-headers-compatibility.test.js) compatibility suites.

The final combined focused run passed 215/216 tests. The existing production-source import characterization exceeded its unchanged five-second limit during the cold Node 22.24 run. Its unchanged isolated rerun passed all 86 proof tests, with that characterization taking 1,939 ms. Both results are retained; no timeout was enlarged. Native-header request expectations account for the actual platform branch: local archives on non-Windows hosts need no download, while downloaded headers and Windows `node.lib` require checksum verification.

Actual production audits after reification report **zero findings in all four scopes**. The root production lock closure is byte-for-byte semantically unchanged. Failed probes and complete audit/graph receipts are preserved under ignored `out/dependency-tooling-2026-12-16/`, including `candidate-safe-tar-path-comparison.json`, `candidate-audit-origin-comparison.json`, `approved-reify-*.json` and `re2-shared-native.result.json`.

The enclosing owner runs final `npm run verify`, renderer/artifact checks and any release operation after integration. Passing the previous 13-gate run under Node 22.16.0 is not reported as verification of this new Node 22.24.0 graph.
