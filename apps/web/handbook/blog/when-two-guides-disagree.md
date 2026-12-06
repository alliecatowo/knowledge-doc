---
title: When two guides disagree
description: How a review traced a paid-plan instruction to a conflicting free allowance and proposed a smaller onboarding edit.
sidebar: false
editLink: false
prev: false
next: false
pageClass: engineering-blog blog-article
---

[Engineering blog](./) · <time datetime="2026-12-04">December 4, 2026</time>

# When two guides disagree

Imagine arriving with one repository to connect. The onboarding guide asks you to choose a paid plan. You might leave before you ever open the plans page, where the first repository is listed as free.

That contradiction appeared in a staging review of two guides in a test repository. Both passages made sense in isolation. Together they gave different answers to a question the reader had to settle before taking the next step.

## Reconstruct the reader’s decision

The reader was trying to connect a first repository. In the onboarding passage, choosing a paid plan appeared to be a prerequisite. The plans passage described an allowance of one repository on Free. The wording could steer an eligible reader into checkout.

There were two ways to change the guide. One was to explain plan tiers in onboarding. The other was to remove the incorrect prerequisite and send the reader directly to the action. The editor proposed a one-sentence replacement.

> Choose Connect GitHub to add your first repository.

The edit leaves the allowance on the plans page, where a maintainer can change it when pricing changes. It also gives the onboarding reader a button to look for. It makes no promise about what happens after adding a second repository.

## Check which passage has authority

Agreement between a new sentence and a second page is a starting point. For this edit, a maintainer can check the current plan catalog and the label of the connection control. If the two passages described different products or different account types, the apparent contradiction might disappear. If neither passage established which rule was current, the useful finding would be a question for the billing owner.

Knowledge Doc attaches a documentation passage and supporting passage to a supported edit. Follow those citations at the assessed revision, then read the paragraphs around each one. A heading such as “For existing paid workspaces” could change the meaning of an otherwise clear sentence.

## Review the change at the size of the problem

The maintainer approved the one-sentence edit. The resulting GitHub draft pull request added one line and removed one line. [Read the staging release notes](https://github.com/alliecatowo/knowledge-doc/blob/main/docs/release.md). Before opening a documentation PR, the service re-reads the target guide and checks that the quoted wording can be replaced at its cited location. If another maintainer has already fixed the line, refresh the assessment. You can inspect the suggestion in Findings while the review is retained, even when it cannot become a patch.

A good closing question for the review is, “Can someone with one repository now find the next action?” That question is narrow enough to answer by reading the changed guide and trying the connection flow. [Read how to inspect a finding](../findings).
