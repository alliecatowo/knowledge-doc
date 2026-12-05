# AI models and credits

Each workspace starts with included hosted inference. One completed hosted review uses one monthly credit. The free plan includes 20 credits. Open **Usage** to see what is available.

## Run a hosted review

Choose an assessed repository and a reader task. Inspect the preview of the passages that will go to Cloudflare Workers AI. Confirm the model and credit cost, then start the review. The free tier uses Llama. An eligible paid workspace can choose an additional model.

Citations refer to the supplied material. A model can misunderstand a passage. Read its proposed edit in the full page before using it. A repository policy can turn off inference.

## Schedule a recurring review

Enable maintenance for the repository and commit `inference.enabled: true`. In **Recurring AI reviews**, a workspace owner can select a task and model, allow 1–20 attempts, and set an expiry up to 90 days away. The schedule reviews changed revisions of the default branch after their assessment completes.

The grant shows both attempts and credits used. Each delivered review costs one included credit. A failed attempt counts toward the attempt limit and costs zero credits. Revoke or renew the grant to change the schedule.

## Use a provider key

Workspace administrators can connect OpenAI, Anthropic, or Google Gemini API credentials under **Settings → Providers**. A repository administrator controls the repository grant. Read the provider name, model, data disclosure and cost before authorizing a request. The provider bills work done with your own credentials under your account.

<a href="/data-handling.html" target="_self">How the service handles repository data</a>

## Use a ChatGPT plan locally

[Connect Codex with a device code](./codex) to review a supported finding from your terminal using your eligible ChatGPT plan or credits.
