# Security policy

**Do not report vulnerabilities in public issues or pull requests.**

- Report privately through GitHub Security Advisories:
  <https://github.com/k1yr5/jackfield/security/advisories/new>
- Full policy (supported versions, scope, testing rules, what to expect):
  [`docs/SECURITY.md`](docs/SECURITY.md)
- How jackfield is designed to be attacked and defended — assets, actors, trust boundaries and
  explicit non-goals: [`docs/THREAT-MODEL.md`](docs/THREAT-MODEL.md)

In short: jackfield 0.1.x is supported; only test your own instance; no denial of service, no
attacking other people's servers, no public disclosure before a fix ships. The shared token is
admin — anything that requires the token is out of scope.
