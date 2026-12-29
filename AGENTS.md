# Repository rules

## Cover safety

- Use Home Assistant's public frontend API and supported cover services. Respect capability flags, missing values, unavailable entities, and partial failures.
- Initialization, rendering, and expanding or collapsing a group must never send motor commands. Dispatch slider commands only after interaction completes. Keep mixed group states visible and make STOP available through each supported stop channel.

## Development

- Keep TypeScript, Lit, esbuild, and Biome minimal. Follow the [development instructions](README.md#development) and run `pnpm check`, `pnpm build`, and `pnpm test` for relevant changes.
- Preserve existing changes. Store working plans, review reports, and handoffs in the ignored `.codex-handoffs/` directory. Use `git check-ignore`, `git ls-files`, and `git status` to verify those files stay out of version control.

## Approvals and review

- Work within the approved phase. Obtain explicit approval before a new phase, a significant architectural or behavioral change, an independent review, a commit, a Git remote operation, a publication, or a deployment.
- Recommend independent review after the first functional card, grouped-cover implementation, configuration API changes, and before release. Keep reviews read-only. Check tracked, staged, and untracked changes, relevant source, and tests for regressions, Home Assistant API compatibility, and motor safety.
- At phase end, report results, verification gaps, and the next step. When asking for approval, recommend a model and reasoning effort with a brief reason. Follow `.codex-handoffs/MAINTAINER_WORKFLOW.md` when it is available locally.
