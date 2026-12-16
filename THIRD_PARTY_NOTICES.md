# Third-party notices and license review

**Planning inventory · 16 December 2026**

No worker build or ruleset has been selected for distribution. This inventory records upstream references for planned components. Release-specific notices remain open.

| Component | Selected release or revision | Upstream terms |
|---|---|---|
| Trivy | Pending first build | [Apache License 2.0](https://github.com/aquasecurity/trivy/blob/main/LICENSE) |
| Semgrep Community Edition engine | Pending first build | [LGPL 2.1](https://docs.semgrep.dev/licensing) |
| Rules maintained in semgrep/semgrep-rules | No rules selected | [Semgrep Rules License 1.0](https://docs.semgrep.dev/licensing) |
| Rules from other publishers | No rules selected | Check the [originating repository's license](https://docs.semgrep.dev/licensing) for each selection |

## Rules and intended use

Track rule rights separately from engine rights. Semgrep describes its maintained rules as limited to internal business use and restricts vendor use in competing products or SaaS offerings. Whether the intended evaluation, distribution or commercial deployment is covered remains unverified. Local execution alone does not establish permission.

## Release checklist

- [ ] Match each component to the exact shipped version and immutable source reference. Check license files at that revision whenever a pin changes.
- [ ] For each ruleset record the publisher, source URL, revision, applicable terms, modifications and intended use. Include separately licensed data and bundled dependencies in the inventory.
- [ ] Collect the license texts, copyright notices, attributions and any source availability information required for the actual distribution.
- [ ] Before sharing a build or deploying to production, document the review date, reviewer, intended audience, distribution model and evidence of applicable rights. Resolve unclear permissions or exclude the affected material.
- [ ] Compare the final artifacts against this inventory and update the README if the permitted scope changes.
