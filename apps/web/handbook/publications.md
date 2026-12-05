# Maintain a VitePress site or wiki

Treat a guide as part of a publication. A setup page may lead to a configuration reference, which points to a troubleshooting section. Review the sequence a reader has to follow.

## VitePress in Git

Select the repository containing the site's Markdown. If the site lives under a directory such as `website/guide/`, include that directory in your [repository policy](./policy). Ignore generated output, caches and vendored packages. The service reads Markdown and static links without running the site's JavaScript configuration.

The repository's documentation view lets you open a page, see its headings and follow recognized relative links. A page outside the assessed scope may still exist on your published site. Generated navigation or a custom Vue component can introduce links that a static scan cannot see.

## A wiki maintained in Git

Markdown wiki pages can live beside the application or in their own connected repository. Open a page such as `Home.md` in the documentation map and follow its links. GitHub stores its built-in Wiki in a separate Git repository. To use those pages in this release, maintain a copy in a repository the GitHub App can select.

## Pick a reader task

Start with a concrete outcome, such as installing the project, configuring a deployment, or recovering from a failed build. Read the instructions in order. A useful change may add a missing prerequisite, clarify which example applies, or send the reader to an existing explanation. An open question is worth taking back to the author when the material does not establish the answer.

## Start a new publication

In a connected repository, open **Authoring**, choose **Documentation site**, then select VitePress, Zola or Sphinx. Specify the audience, the tasks they need to complete and a new output directory. Hosted scaffolding requires an eligible plan. Review the proposed files in a pull request. Existing site content is preserved.

A VitePress scaffold contains a site configuration, a getting-started page, a reference and a local search index configuration. Run `npm install` and `npm run build` in the new directory after reviewing it. A Zola scaffold builds with `zola build`. For Sphinx, install the scaffold's `requirements.txt` in a virtual environment and run `sphinx-build -b html . _build/html`. Run the site build in your own trusted development environment or CI.

Publishing is a separate decision. For GitHub Pages, confirm repository visibility, review the build workflow and configure the Pages source before deploying. A private repository can publish a publicly accessible site.
