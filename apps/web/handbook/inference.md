# AI models and credits

Each workspace starts with included hosted inference. One completed hosted review uses one monthly credit. The free plan includes 20 credits. Open **Usage** to see what is available.

## Run a hosted review

Open a repository and choose **Reviews → New review**. You can expand the selected passages before choosing **Run review**. The result links each finding to its evidence. The History tab lists manual and scheduled attempts.

For a single guide, select **Choose a page to review**. In the documentation map, select the page and choose **Review this page**. Check its path and commit above the passages. You can change the page before sending. The app prepares passages automatically when this commit needs a new assessment. Preparation uses no credits. If the branch moves after you select a page, open the newer revision to review it. Choosing **Run review** sends the displayed passages to the saved model.

Under **Review options**, choose **Navigation** to check whether links lead to the instructions readers expect. The result shows how many supplied links the model could assess. If it could assess one of two links, “No findings in the assessed links” applies to that one link. An attempt that ends with **Review could not finish** uses zero included credits. Select **Gather fresh passages** to retry.

Every new repository starts with the included Llama model. Administrators can save a different model in **Settings → AI and scheduling**. New reviews use that choice automatically. A committed inference policy can restrict which models the repository may use.

Citations refer to the supplied material. A model can misunderstand a passage. Read its proposed edit in the full page before using it. A repository policy can turn off inference.

## Schedule a recurring review

Enable maintenance for the repository and commit `inference.enabled: true`. In repository **Settings → AI and scheduling → Recurring AI reviews**, a workspace owner can select a task and model, allow 1–20 attempts, and set an expiry up to 90 days away. The schedule reviews changed revisions of the default branch after their assessment completes.

The grant shows both attempts and credits used. Each delivered review costs one included credit. A failed attempt counts toward the attempt limit and costs zero credits. Revoke or renew the grant to change the schedule.

## Use a provider key

Open **Settings → AI and scheduling** in the repository. Under **Provider connections**, connect an OpenAI, Anthropic, or Google Gemini project key. Save that provider as the repository’s default model. Read the provider name, model, data disclosure and cost before authorizing a request. The provider bills work done with your own credentials under your account.

<a href="/data-handling.html" target="_self">How the service handles repository data</a>

## Run from a local checkout

Use [Codex with device sign-in](./codex#review-a-guide) and your eligible ChatGPT plan, or [choose a compatible endpoint](./local-provider) with a model and credential you control. Both workflows support reviewing selected guides without a deterministic finding and preview the excerpts before any model call. They use no hosted workspace credits or workspace spending cap. Enable the corresponding committed repository profile and use a CLI version with guide review support.
