# Integration rules

Work from refreshed main using one reviewed branch per tracker. Never edit another owner's paths to clear your check. Request shared changes from F via a separate dependency PR and wait only on that dependency. Preserve other work and report exact head and actual failed, pending or missing evidence. The coordinator merges and closes issues.

[tools/suites.json](tools/suites.json) is the ownership map. The first path is the check directory. Longest matching prefix wins, so tools/integration belongs to I and manuals/inputs and manuals/doc/src/content/docs/mado to J. Each owner supplies a real check.mjs launched with the repository root as working directory. Fail on absent inputs and nonzero child status. Keep generated diagnostics under test-results and caches under .build. Use separate temporary stores per run. Keep the root workspace, lock, CI, contracts, tokens and shared adapters with F. Only manuals and hardware have independent Node environments.

Use [ZM1](contracts/ZM1.md), [wire](contracts/transport.md), [routes](contracts/api.md) and [UI comparisons](design/README.md). Freeze format v1.0.0. Review proposed additions with vectors and K parity before any consumer relies on them. Use the same immutable bytes in every runtime. W owns production components. No route-level palette overrides. Keep local-only fixtures, synthetic mail, test trust roots and browser test assets out of deployment. Never commit credentials, personal records or generated SDKs. Do not publish or deploy from verification.

Run the frozen install and your key, then present and all. Document every missing key. Report independent review and actual runner results on the current SHA. Partial site evidence cannot stand in for all, device bench or release approval.
