# Security policy

jackfield is a local-first tool: one shared token, no accounts, no cloud. Its security posture,
assets, trust boundaries and explicit non-goals are described in
[`docs/THREAT-MODEL.md`](THREAT-MODEL.md). Read that first — it explains what is and is not a
vulnerability.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | Yes — security fixes land on `main` and in the next 0.1.x release |
| Anything older | No |

Before the first tagged release, the only supported version is the current `main` branch.

## Reporting a vulnerability

**Please do not open a public issue, discussion or pull request for a suspected
vulnerability**, and do not disclose it publicly until a fix has shipped.

Report privately through GitHub Security Advisories:

1. Open <https://github.com/k1yr5/jackfield/security/advisories/new>
   (or the repository's **Security** tab → **Report a vulnerability**).
2. Include: affected commit or version, your environment (OS, Node version, how you run
   jackfield: demo/live, loopback or `--host` + token), clear reproduction steps, impact, and any
   proof-of-concept you are comfortable sharing.

If GitHub Advisories is unavailable to you, open a minimal public issue asking for a private
contact channel — without details of the bug — and wait for a reply.

### What to expect

- Acknowledgment within **72 hours** on business days.
- An initial assessment (accepted / needs more information / out of scope) with reasoning.
- For accepted reports: a fix on `main`, a regression test where practical, and credit in the
  advisory and release notes unless you prefer to stay anonymous. Timelines depend on severity
  and complexity; we will keep you updated in the advisory thread.
- Please give us a reasonable window to release a fix before any public disclosure.

## Scope

**In scope** — problems in jackfield's own code or packaging, for example:

- Authentication bypass: reaching the API, assets, stream or artifacts without the token when
  one is configured, or weakening the token check.
- Host header guard bypass in token-less loopback mode (DNS rebinding, origin confusion).
- Cross-site request forgery, open redirect on `?token=`, token leakage through redirects,
  errors, logs or the UI.
- Cross-site scripting in the UI, including stored XSS through pipeline names, prompts, run
  outputs, engine names, model names or artifact names, or through artifact responses (HTML or
  SVG served inline on the app origin).
- Path traversal or arbitrary file read/write/delete through artifact ids, upload names, `--data`
  handling or static asset routes.
- Upload validation gaps: bypassing the mime allow-list or the 20 MB cap, or a name sanitizer
  bypass that injects headers or escapes the artifacts directory.
- Server-side request forgery **outside** the documented engine configuration and the fixed
  localhost discovery list, or redirect following that silently turns a configured engine URL
  into requests to other hosts.
- Denial of service from a single request or a hostile engine response that the documented
  limits (SSE clients, connections, body size, run history, error length) are meant to prevent.
- Resource exhaustion or memory unsafety in the HTTP server, engine client, template expansion or
  SQLite layer.
- Vulnerabilities in the shipped container, systemd unit or installer that weaken the defaults
  described in the threat model.

**Out of scope** — see `docs/THREAT-MODEL.md` §6 for the full list. In short:

- Anything that requires the token (the token is admin: it can configure engine URLs and
  therefore make the server fetch arbitrary `http://`/`https://` endpoints), or access to the
  user's own browser, data directory or machine.
- Missing TLS, HSTS, `Secure` cookies, accounts/roles, audit logs or encryption at rest.
- A hostile or compromised engine, model or local service doing what it is allowed to do
  (logging prompts, returning wrong or malicious content); jackfield is not a sandbox.
- Vulnerabilities in engines, models, Node.js, the browser or Docker themselves — report those
  upstream.
- Self-XSS, missing security headers on pages the server does not control, or clickjacking of
  sites other than jackfield.

## Rules for testing

- **Only test your own jackfield instance** (or an instance you have explicit permission to
  test). Do not probe, scan or attack other people's servers, networks or engines.
- **No denial of service**: do not run load tests, stress tests, resource-exhaustion floods or
  anything that degrades a service for others. Demonstrate a limit with a single minimal request
  or a local test.
- **No data exfiltration, spam, social engineering or physical attacks.**
- Do not access, modify or delete data that is not yours, and do not test against a shared or
  production instance with real user data.
- Keep proof-of-concept material minimal and local (for example a small Node script or `curl`
  against your own instance). Do not use the issue tracker, discussions or pull requests to
  publish details.

## Safe harbor

We will not pursue or support legal action against researchers who act in good faith, follow
this policy, only test their own instances, avoid privacy violations, data destruction and
service disruption, and report findings privately through GitHub Security Advisories. If a third
party reports you for actions consistent with this policy, we will make that clear.

## Non-security bugs

For ordinary bugs and feature requests, open a regular issue using the repository templates.
For a bug that only affects your own data or setup, include your platform and jackfield version
but never paste a real token or private prompt content.
