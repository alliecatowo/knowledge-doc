# Maintain a VitePress site or wiki

Treat a guide as part of a publication. A setup page may lead to a configuration reference, which points to a troubleshooting section. Review the sequence a reader has to follow.

## VitePress in Git

Select the repository containing the site's Markdown. If the site lives under a directory such as `website/guide/`, include that directory in your [repository policy](./policy). Ignore generated output, caches and vendored packages. The service reads Markdown and static links without running the site's JavaScript configuration.

Open **Documentation → Documentation map** to follow a link such as `./configuration#credentials` to its section in the committed guide. The map understands VitePress page names, `.html` links, directory indexes, and static Markdown reference links. The same routing rules inform repository checks and AI reviews. A custom rewrite, generated page, or Vue component can supply a route that Git alone cannot verify.

To review a particular guide, open it in the map and choose **Review this page**. The preview identifies the file and commit and shows the passages the model will receive. Findings point to the selected guide. A linked page or a related instruction can supply the evidence. You can also choose a page from **Reviews → New review**. Running the review uses the repository’s saved model.

## A wiki maintained in Git

GitHub stores its built-in Wiki in a separate Git repository. To review those pages, keep a copy in a repository the GitHub App can select. Put `Home.md` at its root so Knowledge Doc can recognize the wiki. In the documentation map, a link such as `[[Getting Started|Install the CLI]]` opens the committed `Getting-Started.md` page. [GitHub’s wiki link formats](https://docs.github.com/en/communities/documenting-your-project-with-wikis/editing-wiki-content#adding-links)

## Pick a reader task

Start with a concrete outcome, such as installing the project, configuring a deployment, or recovering from a failed build. Read the instructions in order. A useful change may add a missing prerequisite, clarify which example applies, or send the reader to an existing explanation. An open question is worth taking back to the author when the material does not establish the answer.

## Create and deploy a site

In your repository, open **Documentation → Site** and select **Create and deploy**. Knowledge Doc uses the installed GitHub App to read the default branch, builds the site, and gives you an **Open site** link. The Free plan includes a private site. Readers sign in with an account that has access to both the repository and its workspace.

The site can contain up to 16 eligible Markdown pages. When the repository has no guides, it can create a starter from supported repository evidence. A push to the default branch refreshes the site at the same address. Repository scripts, generator plugins and custom themes do not run on the host.

A workspace owner can make a site from a public repository public. Review the selected files and commit before confirming. Updates to those files then publish automatically. Use **Publish new pages…** when you want to add more files to the public site. **Unpublish site** removes the hosted copy.

## Keep the generator source in Git

In a connected repository, open **Documentation → Authoring**, choose **Documentation site**, then select VitePress, Zola or Sphinx. Specify the audience, the tasks they need to complete and a new output directory. Hosted scaffolding requires an eligible plan. Review the proposed files in a pull request. Existing site content is preserved.

A VitePress scaffold contains a site configuration, a getting-started page, a reference and a local search index configuration. Run `npm install` and `npm run build` in the new directory after reviewing it. A Zola scaffold builds with `zola build`. For Sphinx, install the scaffold's `requirements.txt` in a virtual environment and run `sphinx-build -b html . _build/html`. Run the site build in your own trusted development environment or CI.

Publishing is a separate decision. For GitHub Pages, confirm repository visibility, review the build workflow and configure the Pages source before deploying. A private repository can publish a publicly accessible site.
