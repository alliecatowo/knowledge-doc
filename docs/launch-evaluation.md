# Commercial release evaluation

**AC-044 remains open.** This repository contains the protocol and a synthetic scoring test. It contains zero observed human onboarding sessions. Ten independent maintainers must attempt setup on a frozen release. At least eight must reach their first useful assessment unaided. Keyboard and screen-reader users must exercise the core screens and errors, and critical blockers require a verified fix.

## Set up the maintainer study

A facilitator who did not build the onboarding should run the sessions. Have a second observer review borderline outcomes against the same frozen rubric. Recruit maintainers of TypeScript, JavaScript or Python repositories with real guides, including at least two team administrators, two people who usually use assistive technology or keyboard-only navigation and two people unfamiliar with bring-your-own-key (BYOK). Include a keyboard-only user and a screen-reader user. The characteristics may overlap. Exclude people who have built, rehearsed or previously used this onboarding.

Assign the first ten consenting, eligible starters P01 through P10 in order. Retain each started attempt through cutoff, including abandonments, installation failures and unresolved administrator waits. Log declined invitations separately in private aggregate counts. Use R-prefixed receipts for retests. Never replace a primary attempt with a smoother run.

Before enrollment, freeze the deployment URL and full commit, browser build, fixture revisions, release settings, facilitator rubric, start/end dates and cutoff in the private study folder. Give each maintainer equivalent access to a disposable GitHub repository and a fresh workspace state. Start on the product homepage in their preferred browser. Prepare a disposable alternate repository so the selection task is meaningful. Keep hosted sales closed, use deterministic assessment and leave recurring publication disabled for the primary task.

The supplied two-commit fixture adds a required TypeScript argument while the guide still shows the old signature. Use its documented Git SHAs and assessor instructions to prepare equivalent selected repositories in a study organization. Check eligibility, permissions and fixture health before the session without showing the product controls. If using a predeclared clean or limited-scope fixture, freeze its expected result and task rubric before anyone participates. [Fixture and provenance](engine-evidence.md)

Give this prompt once, in the participant’s preferred accessible format. Tell them they may use the product’s public help, take breaks or stop.

> You maintain this SDK. Set up documentation review for your assigned repository. Find its first assessment and decide whether the guide needs to change. Show me what supports your decision. Explain what the product can read, when it can make changes, and what this check costs.

## Score the first assessment

Start timing when the participant has the prompt and the homepage. Stop at the first correct explanation or a recorded stop. Use a 25-minute active-time limit. Pause that clock for documented administrative approval, provider response and assessment queue/processing waits. Record the total elapsed time too. Count each interval once. Agree an administrative cutoff date before recruiting and permit resumption in the same participant record. Stop timers for withdrawal and avoid counting overnight breaks as participant interaction. Record the elapsed interval excluding scheduled breaks in the private notes.

| Core task ID | Observable completion |
| --- | --- |
| `sign_in` | Enters the hosted workspace using their own authorized study identity. |
| `select_repository` | Selects the intended installation and repository and restricts the grant to the assigned repository. A sample review or a browser-only check cannot complete this task. |
| `explain_permissions_cost` | Explains the selected repository's contents access, read-only first assessment, separate consent for recurring writes, and that the deterministic run requires no model key or provider charge. |
| `assess` | Opens a completed assessment for the assigned repository and confirms the evaluated revision or run. |
| `interpret_evidence` | Points to the affected guide and changed declaration, then explains the correction. A preregistered clean case needs a correct explanation of supported scope. A limited case needs the actual limitation and its consequence. |

A participant may re-read the prompt, use their ordinary access technology or independently find public help and still qualify. A hint, walkthrough, pointing at the next control, answering a substantive question or taking over the keyboard marks that core task assisted. After offering help, the researcher can continue observing. System processing and external approval count as waits. If the facilitator resolves a product step on the maintainer’s behalf, record assistance as well. Score the choice and explanation before coaching. Keep post-assessment task results separate from the first-assessment numerator.

## Follow-up tasks and access

After stopping the primary clock, ask each participant to try the following tasks in isolated study resources. Record every outcome, including unavailable capabilities and tasks they did not reach. Do not make a real purchase or publish an external change during these tasks.

| Task IDs | Observer prompt and evidence |
| --- | --- |
| `find_policy`, `change_schedule`, `set_cap` | Find the assessed repository rules, identify a schedule change and set a cap in the disposable setup. Check the applicable units, terms and permission. |
| `dismiss_finding`, `diagnose_incomplete` | Triage a seeded false positive and explain which scope an incomplete assessment could not evaluate. |
| `bootstrap_private`, `run_cli` | Create a local documentation scaffold without publishing and run the standalone checker on an assigned change. |
| `cancel`, `export` | Use a separate, preprovisioned sandbox subscription to cancel renewal. Request and read a workspace export containing only study data. |
| `access_navigation`, `access_error` | With the participant's normal input and assistive tools, move through sign-in, repository selection, results, evidence details, settings and a dialog. Trigger a harmless empty required field and exercise a prepared recoverable load error. Observe labels, reading order, focus, error announcement, retry and return focus. |

Capture the first confusing screen, error category, misunderstood explanation, assistance given and participant's observable recovery in private facilitator notes. Record a critical defect if a core task cannot be completed or recovered using the participant's access mode. Mark major defects for substantial delay or a workaround, and minor defects for friction the participant recovers from unaided. For a critical issue, retain the original observation, record a fix commit and have a fresh independent tester exercise the same task and access mode. Preserve the retest receipt. Re-run the cohort if the onboarding changes materially.

## Offline scorecard

The operator tool uses Python's standard library and runs without network access. Initialize an empty private folder outside the public checkout, using the exact deployed commit. Enter the three CSVs with an offline spreadsheet or text editor. The command creates headers and study metadata only. [Scorecard tool](../scripts/maintainer-study.py)

```sh
mise x -- python3 scripts/maintainer-study.py init /private/research/maintainer-study \
  --revision FULL_DEPLOYED_COMMIT_SHA --deployment staging --evidence human
mise x -- python3 scripts/maintainer-study.py summarize /private/research/maintainer-study
```

- **sessions.csv** takes one row per starter. Use `P01`–`P10` for humans, `S01`–`S10` for a synthetic rehearsal. Record `team_admin` and `new_to_byok` as `yes` or `no`. Use `pointer`, `keyboard`, `screen_reader` or `other_assistive` for their observed mode. States are `in_progress`, `waiting`, `completed`, `blocked`, `abandoned` and `time_limit`. A completed primary attempt has ended at the participant’s decision, which may be correct, incorrect or assisted. Waiting, blocked, abandoned and timed-out attempts need a stop reason from `administrator`, `provider`, `product`, `permissions`, `participant`, `time_limit` or `other`. Enter wall seconds and separate non-overlapping administrative, provider and assessment waits. Enter 0 for an observed zero and leave the timing group empty if unmeasured.
- **tasks.csv** takes one row per participant and task ID above. Record `unaided`, `assisted`, `failed` or `unreached`, whether help was given (`yes` or `no`), active seconds when measured, and the issue ID for a failed task. Preserve help even if the participant still fails. A stop counts as an attempt. At closure, enter `unreached` for each remaining core task. The operator's private notes retain help timing and the first point of confusion.
- **issues.csv** uses anonymous codes such as `I001`. Record the task, severity (`critical`, `major`, `minor`) and status (`open`, `awaiting_retest`, `retested`). A fix needs its full commit. A verified retest also needs a private receipt such as `R001`. Keep any task-specific descriptions in private redacted notes.
- Record informed consent, recruitment eligibility, evaluator roles and conflicts privately. Use assigned study data only. Keep identifying contacts and consent receipts separate from observational records. Never capture private code, terminal history, OAuth URLs, account names, tokens, provider keys or payment details. Agree who can access each record and its deletion date before sessions. Publish only aggregate counts and sanitized product issues. Fixture donation requires separate consent.

The report separates starters, terminal attempts, assisted core attempts, abandonment, wait durations and unaided success. It shows task counts and timing denominators, plus a descriptive 95% Wilson interval for the complete cohort. A partial study has no final rate. A synthetic study always reports `synthetic_only`. Missing required observations, missing cohort characteristics or an unresolved critical defect keep readiness pending. Report follow-up gaps and owner actions alongside the primary result. This ten-person cohort is a directional acceptance test. Four-week retention and independently adjudicated finding quality require separate evidence.

## Finding and patch quality

Use the separate quality trial to freeze the corpus, record independent labels, review findings and score factual claims. Its denominator is repository changes. The maintainer study's denominator is people who attempt setup. [Quality review records](quality-review-format.md)

Freeze the engine revision, rule configuration and held-out set before viewing the results. The planning sample is 500 scenarios across at least 20 unrelated repository families, with approximately 200 actionable changes, 200 unchanged or intentional-history controls, and 100 boundary cases. Keep whole families out of tuning. Independent reviewers first label the expected findings and identify the supporting source and documentation. A second reviewer adjudicates disagreements. Release records should include actual denominators and family counts.

For the published findings, divide verified correct findings by all published findings. For patches, split introduced factual statements into individually reviewable claims, then divide source-supported claims by all introduced factual claims. The proposed thresholds are 95% finding precision and 98% factual support. Also report missed actionable changes, abstentions, incomplete coverage, acceptance without edits and reviewer correction effort. Record protected-region edits or cross-tenant disclosures as individual failures. A zero denominator provides no estimate.

## Release record

| Measure | Observed numerator / denominator | Threshold or decision |
| --- | --- | --- |
| Unaided first assessment | Pending participant study | At least 8 / 10 |
| Correct published findings | Pending independent labels | At least 95% |
| Supported introduced claims | Pending independent labels | At least 98% |
| Protected-region edits or cross-tenant disclosures | Record each observed case | Zero in release suite |
| Manual keyboard and screen-reader findings | Record by severity and affected task | Fix critical blockers and retest |

The [release record](release.md) links the automated, sandbox and production evidence already available.
