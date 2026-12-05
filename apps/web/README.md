# Web application

The React, Vite and Tailwind client runs on the same origin as the Worker. The source-owned button primitive follows the shadcn/ui pattern. Radix Dialog handles modal keyboard focus and dismissal. Fonts are served with the application.

## Run locally

From the repository root, run `mise run setup`, then `mise run dev`. The standalone Vite command is `mise x -- pnpm --filter @docmaint/web dev`. Vite proxies API requests to the Worker on port 8787.

| Route | Available experience |
| --- | --- |
| `/` | Guide maintenance workflow, GitHub signup, eligibility and repository permissions |
| `/pricing` | Monthly plans, active repositories, included AI review units and paid-checkout availability |
| `/docs/` | Product documentation |
| `/workspace` | GitHub sign-in, workspace switching, repository selection, assessment reports, findings, proposal review, activation, authoring, access, usage, billing and data controls |
| `/connect` | GitHub installation callback. The original browser flow and a matching server verification are required. |

The installation flow retains its workspace, state and installation URL in session storage while GitHub handles the return trip.

The deployed brand is configured in `brand.json`. Public build-time overrides are `VITE_DISPLAY_NAME`, `VITE_SUPPORT_URL`, `VITE_PRIVACY_URL` and `VITE_TERMS_URL`. Put private credentials in Worker secrets. Font licenses ship under `public/licenses`.

## Verify

```sh
mise x -- pnpm --filter @docmaint/web contracts
mise x -- pnpm --filter @docmaint/web exec playwright install chromium
mise x -- pnpm --filter @docmaint/web test
```

The contract generator reads the application-owned OpenAPI document. The tests build and serve the production bundle. Public browser tests exercise the GitHub signup request and redirect, published price comparison, retired-route redirects, and responsive accessibility. Authenticated tests supply controlled HTTP responses to verify client authorization, state handling, the appearance picker, keyboard navigation, dialogs and recovery. Worker integration and commercial launch evidence are tracked separately.
