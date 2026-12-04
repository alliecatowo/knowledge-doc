# Commercial release evaluation

Record the release commit, deployment, test date, reviewer names and any relationship to the implementation. Store participant records and private test material in the owner's research workspace. Publish aggregate results and reproducible synthetic failures.

## First assessment

Recruit ten target maintainers who did not build or rehearse the product. Include keyboard-only and screen-reader users in the core-flow evaluation. Give each participant a disposable GitHub repository containing a documented API change and a staging link. Start with an account without a workspace or installation. Test the first run with sandbox payments and optional inference disabled for that scenario.

Use this task prompt without demonstrating the controls:

> You maintain this SDK. Set up documentation review for the repository. Find the first assessment. Show which code and guide lines support the result, explain what the app can read or write, and decide whether you would enable recurring maintenance. Show where you would change the repository rules.

Record time to first usable assessment, whether installation was limited to the intended repository, whether the participant found and interpreted the evidence, and any facilitator intervention. Record whether the participant understood data access, cost and write consent before activation. A participant who needs a walkthrough does not count as unaided. Capture the first confusing screen or inaccessible control and a severity. Retest critical defects with new participants. The acceptance threshold is at least eight unaided successes out of ten.

## Finding and patch quality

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
