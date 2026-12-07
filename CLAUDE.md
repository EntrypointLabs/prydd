# prydd

## Agent skills

### Issue tracker

Issues live in Linear, team **XEND** (key `XEN`) at https://linear.app/entrypoint/team/XEN/active. Use the Linear MCP tools (`mcp__claude_ai_Linear__*`). See `docs/agents/issue-tracker.md`.

### Triage labels

Category labels reuse existing Linear labels (`Bug`, `Feature`). State labels use canonical names (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). Create them in Linear on first use. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context. The domain glossary is `CONTEXT.md` at the repo root, and decisions are ADRs under `docs/adr/` (index in `docs/adr/README.md`). `docs/prydd-master-context.md` is the briefing for outward-facing material. See `docs/agents/domain.md`.

## Third-party credits and logos

When the UI credits a third party (Privy, CoinGecko, a token, a bank), follow that vendor's own attribution or brand guide and use its official logo files, unmodified. Text alone is not enough. For example: "Protected by Privy", or "Price data provided by" next to the CoinGecko logo. Token rows show the token's real logo (CoinGecko `image_url`), with a letter mark only as a fallback when the image fails to load. Demo fixtures use real logo URLs too.
