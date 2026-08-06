# Devlog — tch-agent (BreachWeave-main)

Auto-maintained by `scripts/devlog-hook.mjs` (a Claude Code Stop hook). Each
entry is a compact delta of what changed in the source tree since the previous
stop. Newest entries are at the **bottom** — read bottom-up to get up to speed.

**Format**
- `### · <ts>` — machine delta (file list + net line delta: `+N` / `-N` / `new` / `del`).
- `### 📌 <ts> · <title>` — hand-written milestone (what & why, 1-2 sentences). Add these after significant features/fixes.
- Snapshot: `.claude/devlog.state.json` (script-managed, do not edit).

**Workflow**: before exploring source, read this file bottom-up.

---
### · 2026-08-06 12:03:45 UTC — devlog initialized
- baseline: 709 files (core=340, ui-pentest=207, ui-web=74, libs=60, root=11, docs=6, ui-tui=4, scripts=4, cli=3).
- subsequent stops append deltas automatically below.
### · 2026-08-06 12:13:01 UTC · 1418 changed
- core ×341: evolve/fitness.ts (new), evolve/ingest-util.ts (new), evolve/mount.ts (new), evolve/store.ts (new) +337 more
- ui-web ×74: src/server.ts (new), src/index.html (new), ui/switch.tsx (new), ui/scroll-area.tsx (new) +70 more
- ui-tui ×4: src/solver-app.ts (new), src/index.ts (new), ui-tui/package.json (new), ui-tui/tsconfig.json (new)
- ui-pentest ×207: src/server.ts (new), proxy/pool-manager.ts (new), proxy/ban-detector.ts (new), proxy/config-store.ts (new) +203 more
- libs ×60: pi-mcp-adapter/direct-tools.ts (new), pi-mcp-adapter/lifecycle.ts (new), pi-mcp-adapter/tool-metadata.ts (new), pi-mcp-adapter/cli.js (new) +56 more
- cli ×3: src/main.ts (new), cli/package.json (new), cli/tsconfig.json (new)
- scripts ×4: scripts/generate-builtin-assets.ts (new), scripts/install.ts (new), scripts/build.ts (new), scripts/devlog-hook.mjs (new)
- docs ×6: docs/security-whitepaper.md (new), docs/第二届腾讯云黑客松智能渗透挑战赛MCP接入文档.md (new), docs/features-and-tools.md (new), docs/code-audit-report.md (new) +2 more
- root ×719: AGENTS.md (new), CLAUDE.md (new), ARCHITECTURE.md (new), package.json (new) +715 more
### · 2026-08-06 12:20:07 UTC · 11 changed
- core ×4: runtime/runtime.ts (+125), runtime/types.ts (+41), extension/scope-guard.ts (+13), solver/session.ts (+23)
- ui-web ×1: src/server.ts (+16)
- ui-pentest ×4: config/boundary-parser.ts (M), code-audit/page.tsx (+2), server/code-audit.ts (new), lib/api.ts (+16)
- cli ×1: src/main.ts (+13)
- scripts ×1: scripts/test-glm-sdk.ts (new)
### · 2026-08-06 12:49:40 UTC · 34 changed
- core ×7: tools/src-tools.ts (new), tools/index.ts (+2), config/index.ts (+7), config/builtin-assets.generated.ts (+10) +3 more
- ui-web ×4: runtime/cleanup-dialog.tsx (new), runtime/list-page.tsx (+18), reports/page.tsx (-60), lib/api.ts (+5)
- ui-pentest ×22: src/server.ts (+365), autonomous/persistence.ts (-2), autonomous/orchestrator.ts (+28), autonomous/resource-manager.ts (+82) +18 more
- root ×1: docker-compose.yml (+1)
### · 2026-08-06 12:55:10 UTC · 4 changed
- core ×2: tools/index.ts (M), config/builtin-assets.generated.ts (M)
- ui-web ×1: src/server.ts (-2)
- ui-pentest ×1: c2/index.ts (M)
### · 2026-08-06 12:57:33 UTC · 3 changed
- core ×2: config/builtin-assets.generated.ts (M), runtime/control-cli.ts (M)
- ui-web ×1: src/server.ts (+2)
### · 2026-08-06 12:59:18 UTC · 4 changed
- core ×1: config/builtin-assets.generated.ts (M)
- ui-web ×1: src/server.ts (-1)
- ui-pentest ×2: c2/orchestrator.ts (+1), server/code-audit.ts (+1)
### · 2026-08-06 13:01:14 UTC · 2 changed
- core ×2: config/builtin-assets.generated.ts (M), core/package.json (+1)
### · 2026-08-06 13:06:01 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-06 13:06:21 UTC · 2 changed
- core ×1: config/builtin-assets.generated.ts (M)
- scripts ×1: scripts/build.ts (+4)
### · 2026-08-06 13:19:20 UTC · 10 changed
- core ×4: tools/document-finding.ts (+48), tools/ingest-sub-agent-output.ts (+54), config/builtin-assets.generated.ts (-2), core/package.json (+1)
- ui-pentest ×5: src/server.ts (+85), autonomous/feedback-loop.ts (+4), config/enterprise-boundary.ts (-1), server/evasion.ts (-4) +1 more
- scripts ×1: scripts/build.ts (+15)
### · 2026-08-06 13:36:01 UTC · 14 changed
- core ×6: tunnel/token.ts (new), tunnel/index.ts (new), tunnel/auth-proxy.ts (new), tunnel/localtunnel.ts (new) +2 more
- ui-pentest ×7: src/server.ts (+13), decision/planner.ts (+52), autonomous/orchestrator.ts (+48), config/enterprise-boundary.ts (+14) +3 more
- cli ×1: src/main.ts (+52)
### · 2026-08-06 13:39:31 UTC · 3 changed
- core ×1: tunnel/auth-proxy.ts (+6)
- ui-pentest ×2: src/server.ts (+13), report/reproduce-report.ts (+485)
### · 2026-08-06 13:41:24 UTC · 1 changed
- core ×1: tunnel/tunnel.test.ts (new)
### · 2026-08-06 13:42:51 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-06 13:44:18 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-06 13:46:05 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-06 13:46:30 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-06 13:48:40 UTC · 1 changed
- ui-pentest ×1: src/app.tsx (-12)
### · 2026-08-06 13:55:23 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-06 13:56:07 UTC · 1 changed
- core ×1: payloads/index.ts (new)
### · 2026-08-06 14:02:31 UTC · 2 changed
- core ×2: config/index.ts (+25), references/nps-api-template.md (new)
### · 2026-08-06 14:06:15 UTC · 3 changed
- core ×2: tools/upload-webshell.ts (new), references/redis-playbook.md (new)
- ui-pentest ×1: src/app.tsx (+18)
### · 2026-08-06 14:09:43 UTC · 4 changed
- core ×3: tools/index.ts (+9), tools/deserialize-exploit.ts (new), references/privilege-and-cred-sop.md (new)
- ui-pentest ×1: src/app.tsx (+28)
### · 2026-08-06 14:17:17 UTC · 10 changed
- core ×2: intranet-pentest/SKILL.md (-548), runtime/runtime.ts (+7)
- ui-web ×1: src/server.ts (+43)
- ui-pentest ×7: src/server.ts (+14), tools/captcha-tool.ts (+9), rules/captcha-rules.ts (+8), rules/captcha-tracker.ts (new) +3 more
### · 2026-08-06 14:18:09 UTC · 1 changed
- ui-web ×1: lib/api.ts (+1)
### · 2026-08-06 14:26:48 UTC · 10 changed
- core ×3: tunnel/manager.ts (new), tunnel/index.ts (+2), src/index.ts (M)
- ui-web ×3: src/server.ts (+41), config/payloads.tsx (new), lib/api.ts (+19)
- ui-pentest ×4: autonomous/orchestrator.ts (+28), tools/captcha-tool.ts (+116), easm/types.ts (new), easm/diff.ts (new)
### · 2026-08-06 14:42:27 UTC · 11 changed
- core ×3: config/builtin-assets.generated.ts (+6), runtime/runtime.ts (+47), tunnel/tunnel.test.ts (M)
- ui-web ×5: config/tunnel.tsx (new), config/payloads.tsx (+2), config/page.tsx (+4), lib/api.ts (+31) +1 more
- ui-pentest ×3: src/server.ts (+29), autonomous/orchestrator.ts (+119), easm/pipeline.ts (+6)
### · 2026-08-06 14:50:02 UTC · 10 changed
- core ×7: config/builtin-assets.generated.ts (+8), references/proxy-pool.md (new), references/captcha-bypass.md (new), references/java-deserialization.md (new) +3 more
- ui-pentest ×3: src/server.ts (+68), autonomous/orchestrator.ts (+4), rules/safety-rules.ts (+10)
### · 2026-08-06 15:07:24 UTC · 12 changed
- core ×5: tools/upload-webshell.test.ts (new), tools/deserialize-exploit.test.ts (new), payloads/index.test.ts (new), config/builtin-assets.generated.ts (+4) +1 more
- ui-web ×1: src/server.ts (+12)
- ui-pentest ×6: autonomous/safety-guard.ts (+193), autonomous/orchestrator.ts (+2), phases/exploitation.ts (+53), easm/page.tsx (+96) +2 more
### · 2026-08-06 15:15:34 UTC · 6 changed
- core ×1: payloads/index.test.ts (M)
- ui-web ×1: lib/api.ts (+2)
- ui-pentest ×4: autonomous/orchestrator.ts (+56), easm/page.tsx (+230), rules/captcha-tracker.ts (M), lib/api.ts (M)
### · 2026-08-06 15:19:43 UTC · 3 changed
- core ×1: builtin/autonomous-pentest.md (-41)
- ui-pentest ×2: autonomous/orchestrator.ts (+5), lib/api.ts (M)
### · 2026-08-06 15:24:28 UTC · 2 changed
- core ×1: builtin/autonomous-pentest.md (-86)
- ui-pentest ×1: autonomous/orchestrator.ts (+3)
### · 2026-08-06 15:31:26 UTC · 3 changed
- core ×3: builtin/autonomous-pentest.md (-101), tools/deserialize-exploit.ts (M), references/scan-workflows.md (new)
### · 2026-08-06 15:43:33 UTC · 8 changed
- core ×5: tools/upload-webshell.test.ts (+6), tools/deserialize-exploit.test.ts (+6), config/types.ts (+26), config/quick-import.ts (new) +1 more
- ui-pentest ×3: autonomous/orchestrator.ts (+31), tools/captcha-tool.ts (+1), lib/ddddocr-solver.ts (new)
### · 2026-08-06 15:50:42 UTC · 11 changed
- core ×9: config/index.ts (+177), config/builtin-assets.generated.ts (+12), references/custom-templates.md (new), references/oauth-attacks.md (new) +5 more
- ui-pentest ×2: autonomous/orchestrator.ts (+12), tools/captcha-tool.ts (+21)
### · 2026-08-06 15:51:16 UTC · 1 changed
- core ×1: nuclei-skill/SKILL.md (-231)
### · 2026-08-06 15:53:53 UTC · 1 changed
- core ×1: ad-pentest/SKILL.md (-113)
### · 2026-08-06 15:59:18 UTC · 4 changed
- core ×2: config/index.ts (+20), jwt-oauth-token-attacks/SKILL.md (-166)
- ui-pentest ×2: autonomous/orchestrator.ts (M), rules/captcha-tracker.ts (+2)
### · 2026-08-06 16:11:48 UTC · 11 changed
- core ×6: references/internal-service-exploitation.md (new), references/cloud-metadata.md (new), references/confirmation-methodology.md (new), references/ip-bypass.md (new) +2 more
- ui-pentest ×4: src/server.ts (+133), mcp-servers/captcha-solver.ts (+17), tools/captcha-tool.ts (+143), rules/captcha-tracker.ts (-1)
- root ×1: package.json (-1)
### · 2026-08-06 16:14:47 UTC · 3 changed
- core ×2: builtin/code-audit.md (new), config/index.ts (+1)
- ui-pentest ×1: mcp-servers/captcha-solver.ts (+37)
### · 2026-08-06 16:36:10 UTC · 305 changed
- core ×298: config/quick-import.test.ts (new), builtin/vuln-mining.md (new), builtin/evasion.md (new), config/builtin-assets.generated.ts (+22) +294 more
- ui-web ×1: src/index.ts (+5)
- ui-pentest ×4: config/company-store.ts (new), mcp-servers/captcha-solver.ts (+26), browser/playwright-engine.ts (+55), browser/challenge-detector.ts (new)
- cli ×1: cli/tsconfig.json (+1)
- root ×1: tsconfig.json (+1)
### · 2026-08-06 16:38:26 UTC · 3 changed
- core ×1: builtin/autonomous-pentest.md (M)
- ui-web ×1: src/server.ts (+95)
- ui-pentest ×1: src/server.ts (+1)
### · 2026-08-06 16:44:45 UTC · 8 changed
- core ×4: config/types.ts (+7), config/index.ts (+2), config/builtin-assets.generated.ts (M), pentest-playbook/SKILL.md (M)
- ui-pentest ×4: src/server.ts (+5), autonomous/persistence.ts (-7), mcp-servers/browser-automation.ts (+18), easm/__smoke__.ts (new)
### · 2026-08-06 17:09:28 UTC · 16 changed
- core ×1: runtime/runtime.ts (-1)
- ui-web ×1: lib/api.ts (+40)
- ui-pentest ×13: src/server.ts (+50), persistence/recovery.ts (+9), autonomous/persistence.ts (M), autonomous/AutonomousDashboard.tsx (+59) +9 more
- docs ×1: docs/features-and-tools.md (+48)
### · 2026-08-06 17:13:02 UTC · 7 changed
- ui-web ×1: lib/quick-import-draft.ts (new)
- ui-pentest ×4: autonomous/orchestrator.ts (+30), phases/recon.ts (M), autonomous/AutonomousDashboard.tsx (+41), easm/__smoke__.ts (del)
- docs ×1: docs/new-modules-outline.md (+14)
- root ×1: .gitignore (+5)
### · 2026-08-06 17:19:50 UTC · 9 changed
- ui-pentest ×9: self-healing/watchdog.ts (+46), persistence/recovery.ts (+9), autonomous/orchestrator.ts (+25), phases/verification.ts (M) +5 more
