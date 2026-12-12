# Root tooling patch compatibility — December 11, 2026

Two remaining High findings could be removed without upgrading EAS CLI 23.2.0. Its exact child pins prevented ordinary in-range updates; npm's suggested EAS 28 upgrade was not the minimum necessary change.

| Dependency selection | Retained patch | Actual caller characterized |
| --- | --- | --- |
| `joi@^17.0.0` | `17.13.9` | EAS's pure `CredentialsJsonSchema`: synthetic valid input, required fields and unknown-field rejection |
| `minimatch@^5.0.0` | `5.1.9` | EAS's actual bundle-identifier matcher: matching wildcard, foreign identifier, missing entitlement and malformed identifier |

The schema module constructs validators only. Tests supply synthetic strings and do not open credential files. The bundle matcher is extracted from the installed EAS function into a VM without loading its Apple helpers. Existing Minimatch 3, 6, 9 and 10 branches are not replaced by these overrides.

## Tar compatibility blocker

Tar is consumed through public `create`, `list` and `extract` APIs by EAS CLI, electron-builder's `app-builder-lib`, Firebase CLI and `node-gyp`. Inspected calls include file and stream extraction, `strip`, `filter`, prefixed gzip creation, `portable`, `onWriteEntry` mode handling and entry enumeration. No private Tar imports were found in these callers.

The archive characterization checks each owner's resolved Tar library. It verifies retained file content, prefix, header mode, filtered file/stream extraction and rejection of parent-directory entries without writes outside an owned fixture directory. A first draft incorrectly equated Windows filesystem mode `0666` with portable archive mode `0644`; the precise Windows characterization was corrected against unchanged Tar 7 before dependency edits.

Both proposed security versions declare Node `>=22`, which includes the pinned Node 22.16.0. However, Tar **8.0.2 and 8.1.7** fail the unchanged valid-archive cases on this Windows host: `create({ cwd, prefix: 'project', gzip: true, portable: true }, ['.'])` produces the directory entry while omitting its files. Both entry callback names were checked; callback renaming does not explain the omission. EAS and electron-builder use this archive pattern, so suppressing the assertion or forcing the override would permit incomplete artifacts.

Neither Tar 8 version was retained. The original exact Tar `7.5.19` and `7.5.22` resolutions were restored, and no Tar override remains. Tar's current High findings and the propagated EAS High finding remain explicit development-tooling debt. Address them through a compatible archive-stack upgrade or reviewed upstream correction while preserving the archive-completeness tests. This record grants no exception or publication approval.

## Executed validation

- Before changes: [validation](../../../scripts/eas-validation-compatibility.test.js) and [archive](../../../scripts/eas-archive-compatibility.test.js) characterizations passed all 10 cases.
- Tar 8.0.2 experiment: four valid-archive cases failed; four invalid-path cases passed. The remaining dependency checks passed. This was rejected.
- Isolated Tar 8.1.7 probe: the unchanged archive suite again had four failures and four passes. This was rejected.
- After restoring Tar 7 and retaining Joi/Minimatch patches: five focused files passed all 19 tests, including the previous workbook, stream, RSA, WebSocket and gRPC cases.
- Fresh complete root audit: zero Critical, two High (`eas-cli`, `tar`), 34 Moderate and one Low affected package entries. The two retained High entries are not reported as patched or accepted.

Evidence remains under ignored `out/orbit-status-dependencies-2026-12-11/`, including the safe final audit, both rejected Tar probes and the resolver snapshots. Final independent npm 10.9.2 installs, all 13 verification gates, 18 operational smoke paths and packaged-runtime checks subsequently passed; the actual packaged runtime excludes EAS, Tar and the Node archive stack. The nonzero development-tool audit remains explicit. See the [final platform brief](2026-12-11-orbit-platform-status.md) for exact source and artifact evidence; the focused caller tests alone are not the release gate.
