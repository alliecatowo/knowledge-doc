# Contributing

Install mise, clone the repository, run `mise install`, then `mise run setup` and `mise run check`. See the README for running the web app and CLI. Use synthetic fixtures in issue reports and tests. Describe the reader task, source evidence, affected files and expected check result when reporting a missed finding.

Open a pull request against main. CI runs the engine, API and browser suites and bundles the Worker. Changes to evidence classification, write authority or subscriptions should include a regression test. Describe retention and permission impacts in the review. See SECURITY.md for confidential reports.
