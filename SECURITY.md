# Security Policy

## Supported Versions

Security fixes are applied to the latest release on the `main` branch.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately using one of the following channels:

1. **GitHub Security Advisories** (preferred): Open a private report under **Security → Advisories → Report a vulnerability** on `https://github.com/Ronyeel/astryx`.
2. **Email**: Contact `victaaronniel73@gmail.com` with the subject `[ASTRYX Security]`.

Please include:

- A clear description of the vulnerability and its potential impact.
- Reproduction steps or a minimal proof of concept.
- The ASTRYX version and operating system tested.

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.

## Scope & Architecture Notes

- Local repository scanning, dependency analysis, and SQLite persistence run 100% locally.
- Imported GitHub repositories are downloaded via GitHub's tarball API and extracted with strict path-traversal, symlink, file-count, and size limits directly into local storage — never uploaded to Supabase.
- `GEMINI_API_KEY` and OAuth client secrets are stored strictly in Supabase Edge Function / Auth secrets, never bundled in the desktop client.
