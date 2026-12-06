---
title: Scoping a VitePress site or wiki
description: A worked repository policy for selecting handwritten Markdown, choosing source evidence and protecting historical decisions.
sidebar: false
editLink: false
prev: false
next: false
pageClass: engineering-blog blog-article
---

[Engineering blog](./) · <time datetime="2026-12-04">December 4, 2026</time>

# Scoping a VitePress site or wiki

Start with a page a reader uses. For a VitePress setup guide, that might be `website/guide/getting-started.md`. Its published URL tells you where the reader lands. Its Git path tells you what a maintainer can change.

Now look around it. The site may contain Markdown guides, generated API reference, architecture decisions, a JavaScript configuration and the built HTML. Including the whole directory obscures which of those files should receive a prose edit.

## Write down the boundary

For a repository with guides in `website/guide/`, decisions under that guide directory, and implementation in `src/`, the following `docs-maintenance.yaml` belongs at the repository root.

```yaml
schema_version: "1"
docs:
  include: ["website/guide/**/*.md"]
  exclude: ["website/guide/generated/**"]
  protected: ["website/guide/decisions/**"]
source:
  include: ["src/**"]
  exclude: ["src/generated/**"]
pull_requests:
  maintenance: false
```

Trace three files through it. A handwritten `website/guide/setup.md` matches the documentation scope. A reference at `website/guide/generated/api.md` is excluded, so changes belong with its generator. An accepted decision at `website/guide/decisions/storage.md` is protected from maintenance edits. An implementation file in `src/` can supply evidence about the setup instructions without becoming the target of a guide patch.

The VitePress configuration and build directory fall outside the selected Markdown path. If the navigation is assembled by Vue components, use your normal site build to inspect it. A static review of committed Markdown cannot establish every route available on the rendered site.

## Use the same test for a wiki

For a wiki kept alongside code, change the documentation include list to match its real entry point and pages, for example `["Home.md", "wiki/**/*.md"]`. Update the exclusion and protection patterns to match that layout too. Then follow a link from the home page into a task guide. Does the target fall inside the scope you just described?

GitHub's built-in Wiki has its own Git repository. Installing the App on the application repository does not import those wiki pages. For this workflow, choose a repository the App can select that actually contains the Markdown you intend to maintain. A separate documentation repository can work just as well.

## Check the effective policy at the revision you will review

```sh
doc-maintain config validate
doc-maintain config show --head HEAD
```

Run those commands in the chosen repository after committing the policy. Validation checks its shape. Reading the effective policy at `HEAD` checks that the selected revision contains the paths you meant to use. Finally, run a repository assessment and open a known guide in the documentation map. Follow one recognized relative link and check a protected decision against the policy.

The example keeps maintenance PRs disabled. When the file selection looks right, a policy change and repository activation can authorize recurring maintenance. Keep that change reviewable alongside the guide it affects. [Read the policy reference](../policy).
