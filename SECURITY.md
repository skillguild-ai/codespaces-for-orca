# Security

## How to tell us about a security problem

Tell us privately, not in a public issue. On the repository's page at GitHub, open the tab **Security** and choose **Report a vulnerability**. Only the maintainers see what you write there.

Say what you did, what happened, and which versions of the plugin, Orca and `gh` you used. Leave out real tokens and passwords: a made-up one shows the problem as well.

## What counts

- A way to open a port of a Codespace to others, or to keep one open that the plugin should have made private.
- A token, a password or a sign-in that ends up in a log, a record, a letter to a bot or an answer of a tool.
- Code that runs where it should not: on your Mac from the Codespace, in the plugin's connection script, or through a name or a text that the plugin passes on.

## What to expect

This is a project of a few people, in their own time. We read every report and answer as soon as we can, but we promise no time for an answer or a fix. When a report holds, we fix it and say so in [CHANGELOG.md](CHANGELOG.md).
