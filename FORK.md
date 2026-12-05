<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# This fork's `dev` branch

`ozonejunkieau/ScanRuler` branch `dev` is upstream [CNCKitchen/ScanRuler](https://github.com/CNCKitchen/ScanRuler)
`main` with open pull requests merged in, so they can be used before they land. It exists only on
this fork and is never the base of an upstream pull request. Upstream pull requests come from their
own branches off upstream `main`, such as `feat/paraboloid` and `feat/circle-in-plane`.

| PR | What | Merge commit on `dev` |
| --- | --- | --- |
| [#160](https://github.com/CNCKitchen/ScanRuler/pull/160) | Paraboloid element (the owner's PR) | `0509031`, review fixes in `bdab7a0` |
| [#155](https://github.com/CNCKitchen/ScanRuler/pull/155) | Name a fitted surface when creating it | `ea6fe42` |
| [#133](https://github.com/CNCKitchen/ScanRuler/pull/133) | Point clouds, Merge workspace, Cloud Tools, Reverse engineer on clouds | `0f2a673`, plus `84b44ae` |
| branch `feat/circle-in-plane`, not yet a PR | A circle fitted to marked points, in a plane (a tapped hole seen only just inside its mouth) | the merge of `feat/circle-in-plane` |

The top section of `CHANGELOG.md` records them, with the fixes made to carry #133 onto current
`main`. That section, and this file, belong to `dev` only.

## Updating

```bash
git fetch origin
git fetch origin pull/133/head:pr-133 pull/155/head:pr-155
git checkout dev
git merge origin/main        # then each PR only if its head moved:
git merge pr-155
git merge pr-133
git merge feat/paraboloid
git merge feat/circle-in-plane
```

Use merges, not rebases, so each PR stays one merge that can be dropped with
`git revert -m 1 <merge>`.

When #133 is re-merged, expect conflicts in:
- `src/core/capabilities.ts`, which classes each worker operation as needing triangles or not;
- `src/workers/meshWorker.ts`;
- `src/core/fit/icp.ts`, which has the `widenCut` option Merge's layer alignment turns off;
- #133's worker tests, which filter `progress` messages.

`mcp/src/commands.json` was merged by hand; regenerate it when convenient.

Verify after any update:
- `npx tsc --noEmit`, `npx vitest run` and `npm --prefix mcp test`;
- the boundary, units and CSP checks;
- `npm run e2e:ci`.

## Plugins linked in locally

A plugin kept in its own repo can be linked in as a symlink under `plugins/`, with a local `vite.symlink.config.ts` that keeps symlinks as
they are. Both stay in the repo's git exclude list, so neither is committed here. Run the app with the
plugin:

```bash
npx vite --config vite.symlink.config.ts --port 5175
```

A point cloud opens only when it carries normals; **Mesh this cloud** turns one into a mesh for the
workspaces that need triangles.
