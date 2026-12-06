# Work through findings

Open **Findings** in the workspace for open AI findings and repository checks across the repositories you can read. For one repository, open **Reviews → Findings**. Both inboxes show the same open findings and link to the same evidence.

## Read the evidence

For a deterministic finding, compare the cited guide with the evidence at the stated revision. Supported checks cover public declarations, API operations, CLI options and relative links. A partial scan reports its coverage limits.

An AI finding starts with the guide. Choose a reader task and inspect the excerpts before starting the review. A supported edit includes a proposed replacement and another passage that backs it up. An editorial question identifies a place where the author needs to supply an answer. An assessment can finish without finding a change.

## Decide what belongs in the guide

Read the full section before accepting wording. Consider audience, prerequisites and the next step at the end of the page. A check against the default branch may be out of date once another author merges a change. Refresh the assessment before preparing a proposal for the new revision.

[Publish a correction](./publishing) when the evidence supports an edit.

If an AI suggestion is incorrect or has already been addressed, a repository maintainer can dismiss it in the review result. Dismissal removes it from both open inboxes and prevents preparing a patch from the finding. If its patch was approved or queued, dismissal cancels that approval. Restore the finding from the original review to return it to the inbox while its evidence is current. Publishing the patch then requires fresh approval. A pull request that is already open remains on GitHub.

## Review history

In a repository, **Reviews → History** lists manual and scheduled attempts. Select a completed review to see its findings, proposed wording and cited lines. In the workspace **Findings** inbox, **Open AI review** goes directly to the result that produced that finding.

The timeline keeps source-free receipts for 31 days. You can read the cited passages while the assessment is retained and its revision and policy are still current. When the passages expire, the receipt can still show when the review ran. Counts are shown only when recorded.
