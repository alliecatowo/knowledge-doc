# Web application

The React, Vite and Tailwind client runs on the same origin as the Worker. The source-owned button primitive follows the shadcn/ui pattern. Radix Dialog handles modal keyboard focus and dismissal. Fonts are served with the application.

## Run locally

From the repository root, run `mise run setup`, then `mise run dev`. The standalone Vite command is `mise x -- pnpm --filter @docmaint/web dev`. Vite proxies API requests to the Worker on port 8787.

| Route | Available experience |
| --- | --- |
| `/` | Product workflow, supported formats, planned or active monthly catalog and sign-in |
| `/sample` | Read-only synthetic assessment with evidence, a diff, a documentation map and measured coverage |
| `/check` | Account-free static assessment in a browser worker. Paste before and after declarations and one Markdown document. Each input is limited to 64 KiB. The revised document is rechecked before download. |
| `/workspace` | GitHub sign-in, workspace switching, repository selection, assessment reports, findings, proposal review, activation, authoring, access, usage, billing and data controls |
| `/connect` | GitHub installation callback. The original browser flow and a matching server verification are required. |

The local checker uses the shared engine with worktree snapshot digests. Its inputs exist in memory and are discarded when the visitor leaves the route. The source snippets are not sent to a server, executed, or saved to browser storage. The installation flow retains its workspace, state and installation URL in session storage while GitHub handles the return trip.

The deployed brand is configured in `brand.json`. Public build-time overrides are `VITE_DISPLAY_NAME`, `VITE_SUPPORT_URL`, `VITE_PRIVACY_URL` and `VITE_TERMS_URL`. Put private credentials in Worker secrets. Font licenses ship under `public/licenses`.

## Verify

```sh
mise x -- pnpm --filter @docmaint/web contracts
mise x -- pnpm --filter @docmaint/web exec playwright install chromium
mise x -- pnpm --filter @docmaint/web test
```

The contract generator reads the application-owned OpenAPI document. The tests build and serve the production bundle. Public sample and local-checker tests use the real fixtures and engine. Authenticated UI tests supply controlled HTTP responses to exercise client authorization states, routing, request payloads and error handling. Worker integration tests and commercial launch evidence are tracked separately.

The Chromium checks cover the evidence workflow, verified replacement, corrected and incomplete inputs, prevented callback claims, closed checkout, role-limited navigation, cross-workspace state clearing, unpublished bootstrap, quota failure, explicit activation, and four automated mobile accessibility checks. Keyboard interaction covers source-revision comparison, patch verification, the workspace drawer, the command palette and dialog dismissal. Signed-in checks cover the System, Light and Dark selector across mobile and desktop, including persistence and operating-system changes. The automated accessibility checks target WCAG A/AA rules provided by axe. Representative-maintainer onboarding and assistive-technology trials remain an external research milestone.

On December 4, 2026, Chromium opened the staging and production local-check pages over HTTPS, ran the example, and displayed one finding and its verified replacement. Both responded with a self-origin worker CSP. The checker issued zero non-GET requests during execution, reported zero browser page errors and had zero automated axe violations in the tested result view. The live check did not authenticate, install an App, create a pull request or initiate payment. [Staging checker](https://knowledge-doc-staging.alliecatowo.workers.dev/check) · [Production checker](https://knowledge-doc.alliecatowo.workers.dev/check)
