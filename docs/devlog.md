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
### · 2026-08-08 03:34:07 UTC · 139 changed
- core ×58: evolve/store.ts (-13), evolve/govern.ts (-4), evolve/index.ts (-10), evolve/sources.ts (-1) +54 more
- ui-web ×7: src/server.ts (M), config/models.tsx (M), config/host.tsx (-78), config/page.tsx (-1) +3 more
- ui-pentest ×71: src/server.ts (-2059), self-healing/bypass.ts (-102), self-healing/watchdog.ts (M), autonomous/safety-guard.ts (-502) +67 more
- scripts ×2: scripts/build.ts (-8), scripts/devlog-hook.mjs (-5)
- root ×1: CLAUDE.md (-13)
### · 2026-08-08 03:35:25 UTC · 1657 changed
- core ×790: evolve/fitness.ts (new), evolve/ingest-util.ts (new), evolve/mount.ts (new), evolve/store.ts (new) +786 more
- ui-web ×156: src/server.ts (new), src/index.html (new), ui/switch.tsx (new), ui/scroll-area.tsx (new) +152 more
- ui-tui ×8: src/solver-app.ts (new), src/index.ts (new), ui-tui/package.json (new), ui-tui/tsconfig.json (new) +4 more
- ui-pentest ×525: src/server.ts (new), proxy/pool-manager.ts (new), proxy/ban-detector.ts (new), proxy/config-store.ts (new) +521 more
- libs ×120: pi-mcp-adapter/direct-tools.ts (new), pi-mcp-adapter/lifecycle.ts (new), pi-mcp-adapter/tool-metadata.ts (new), pi-mcp-adapter/cli.js (new) +116 more
- cli ×6: src/main.ts (new), cli/package.json (new), cli/tsconfig.json (new), src/main.ts (del) +2 more
- scripts ×14: evolve/cycle.ts (new), scripts/generate-builtin-assets.ts (new), scripts/install.ts (new), scripts/test-glm-sdk.ts (new) +10 more
- docs ×18: docs/security-whitepaper.md (new), docs/第二届腾讯云黑客松智能渗透挑战赛MCP接入文档.md (new), docs/features-and-tools.md (new), docs/ui-preview.html (new) +14 more
- root ×20: AGENTS.md (new), CLAUDE.md (new), ARCHITECTURE.md (new), package.json (new) +16 more
### · 2026-08-08 03:36:40 UTC · 2 changed
- core ×1: config/builtin-assets.generated.ts (M)
- ui-pentest ×1: self-healing/watchdog.ts (M)
### · 2026-08-08 03:39:13 UTC · 5 changed
- core ×2: config/builtin-assets.generated.ts (M), runtime/runtime.ts (+37)
- ui-pentest ×3: lib/api.ts (+173), src/app.tsx (+3), data/app-nav.ts (+2)
### · 2026-08-08 03:40:15 UTC · 1 changed
- core ×1: runtime/runtime.ts (+13)
### · 2026-08-08 03:42:12 UTC · 3 changed
- core ×1: runtime/runtime.ts (+12)
- ui-pentest ×2: src/server.ts (+32), evolve/page.tsx (new)
### · 2026-08-08 03:48:11 UTC · 8 changed
- core ×6: evolve/index.ts (+10), evolve/integration.ts (-142), config/types.ts (+67), config/index.ts (+170) +2 more
- ui-pentest ×1: ui-pentest/package.json (+1)
- scripts ×1: scripts/build.ts (+8)
### · 2026-08-08 03:48:17 UTC · 9 changed
- core ×6: evolve/index.ts (+10), evolve/integration.ts (-142), config/types.ts (+67), config/index.ts (+170) +2 more
- ui-pentest ×2: c2/ai-loop.ts (M), ui-pentest/package.json (+1)
- scripts ×1: scripts/build.ts (+8)
### · 2026-08-08 03:49:05 UTC · 2 changed
- core ×2: evolve/index.ts (+7), evolve/integration.ts (+189)
### · 2026-08-08 03:50:53 UTC · 3 changed
- core ×2: config/builtin-assets.generated.ts (-2), evolve/integration.ts (del)
- ui-pentest ×1: server/code-audit.ts (+31)
### · 2026-08-08 03:51:07 UTC · 3 changed
- core ×2: config/builtin-assets.generated.ts (-2), evolve/integration.ts (del)
- ui-pentest ×1: server/code-audit.ts (+49)
### · 2026-08-08 03:53:59 UTC · 2 changed
- core ×1: config/builtin-assets.generated.ts (M)
- ui-pentest ×1: server/code-audit.ts (+376)
### · 2026-08-08 04:24:46 UTC · 4 changed
- ui-pentest ×4: src/server.ts (+40), evolve/page.tsx (+3), code-audit/page.tsx (+282), lib/api.ts (+58)
### · 2026-08-08 04:27:01 UTC · 1 changed
- ui-pentest ×1: server/evolve.ts (+2)
### · 2026-08-08 04:30:31 UTC · 3 changed
- core ×2: evolve/index.ts (-4), evolve/integration.ts (new)
- ui-pentest ×1: server/code-audit.ts (-3)
### · 2026-08-08 04:34:10 UTC · 3 changed
- core ×2: evolve/store.ts (+2), evolve/sources.ts (+3)
- ui-pentest ×1: server/code-audit.ts (+3)
### · 2026-08-08 04:36:15 UTC · 1 changed
- core ×1: evolve/govern.ts (+2)
### · 2026-08-08 04:42:46 UTC · 1 changed
- ui-pentest ×1: scanners/js-scanner.ts (+7)
### · 2026-08-08 04:47:49 UTC · 1 changed
- core ×1: solver/session.ts (M)
### · 2026-08-08 04:52:39 UTC · 1 changed
- core ×1: solver/session.ts (+1)
### · 2026-08-08 05:23:18 UTC · 1 changed
- ui-pentest ×1: src/server.ts (+25)
### · 2026-08-08 05:24:53 UTC · 2 changed
- ui-pentest ×2: src/server.ts (+24), config/safety-mode.tsx (+2)
### · 2026-08-08 05:26:52 UTC · 2 changed
- core ×2: tools/upload-webshell.ts (+9), tools/deserialize-exploit.ts (+8)
### · 2026-08-08 05:26:56 UTC · 1 changed
- core ×1: tools/upload-webshell.ts (+9)
### · 2026-08-08 05:27:05 UTC · 2 changed
- core ×2: tools/upload-webshell.ts (+9), tools/deserialize-exploit.ts (+8)
### · 2026-08-08 05:28:56 UTC · 3 changed
- ui-pentest ×3: src/server.ts (+23), runtime/detail-page.tsx (+26), lib/api.ts (+14)
### · 2026-08-08 05:29:07 UTC · 3 changed
- ui-pentest ×3: src/server.ts (+23), runtime/detail-page.tsx (+26), lib/api.ts (+14)
### · 2026-08-08 05:30:04 UTC · 1 changed
- ui-pentest ×1: runtime/detail-page.tsx (M)
### · 2026-08-08 05:30:54 UTC · 1 changed
- ui-pentest ×1: runtime/detail-page.tsx (+3)
### · 2026-08-08 05:32:46 UTC · 1 changed
- ui-pentest ×1: runtime/detail-page.tsx (+28)
### · 2026-08-08 05:34:32 UTC · 1 changed
- core ×1: config/index.ts (+3)
### · 2026-08-08 05:39:40 UTC · 6 changed
- core ×5: tools/upload-webshell.test.ts (+70), tools/deserialize-exploit.test.ts (+69), config/builtin-assets.generated.ts (M), solver/global-safety-state.ts (M) +1 more
- ui-pentest ×1: rules/safety-rules.ts (M)
### · 2026-08-08 05:43:09 UTC · 2 changed
- ui-pentest ×2: runtime/detail-page.tsx (+15), lib/api.ts (M)
### · 2026-08-08 05:55:34 UTC · 1 changed
- ui-pentest ×1: src/server.ts (+125)
### · 2026-08-08 06:02:47 UTC · 5 changed
- core ×1: solver/session.ts (+3)
- ui-pentest ×4: evasion/store.ts (new), evasion/audit.ts (new), evasion/types.ts (new), evasion/encoders.ts (+232)
### · 2026-08-08 06:03:18 UTC · 1 changed
- ui-pentest ×1: evasion/encoders.ts (-2)
### · 2026-08-08 06:06:04 UTC · 1 changed
- core ×1: config/index.ts (+3)
### · 2026-08-08 06:07:35 UTC · 4 changed
- core ×1: runtime/runtime.ts (+3)
- ui-pentest ×3: src/server.ts (+5), runtime/list-page.tsx (+3), lib/api.ts (M)
### · 2026-08-08 06:07:41 UTC · 4 changed
- core ×1: runtime/runtime.ts (+3)
- ui-pentest ×3: src/server.ts (+5), runtime/list-page.tsx (+3), lib/api.ts (M)
### · 2026-08-08 06:10:25 UTC · 5 changed
- core ×3: tunnel/manager.ts (+53), tunnel/index.ts (M), src/index.ts (M)
- ui-pentest ×2: src/server.ts (+6), runtime/list-page.tsx (+30)
### · 2026-08-08 06:11:45 UTC · 3 changed
- ui-pentest ×3: src/server.ts (-1), runtime/list-page.tsx (+3), ui-pentest/vite.config.ts (+3)
### · 2026-08-08 06:13:32 UTC · 2 changed
- ui-pentest ×2: config/tunnel.tsx (+22), lib/api.ts (+5)
### · 2026-08-08 06:18:06 UTC · 3 changed
- core ×1: tunnel/manager.ts (-1)
- ui-pentest ×2: rules/safety-rules.ts (+14), server/evasion.ts (-153)
### · 2026-08-08 06:22:54 UTC · 4 changed
- core ×3: builtin/autonomous-pentest.md (+8), config/index.ts (+10), tunnel/manager.ts (+5)
- ui-pentest ×1: server/evasion.ts (+304)
### · 2026-08-08 06:23:11 UTC · 1 changed
- core ×1: builtin/autonomous-pentest.md (+19)
### · 2026-08-08 06:26:05 UTC · 1 changed
- core ×1: config/index.ts (M)
### · 2026-08-08 06:29:20 UTC · 1 changed
- core ×1: config/index.ts (+45)
### · 2026-08-08 06:31:16 UTC · 4 changed
- core ×1: config/index.ts (+8)
- ui-pentest ×3: autonomous/orchestrator.ts (+35), server/evasion.ts (M), lib/api.ts (+120)
### · 2026-08-08 06:33:55 UTC · 6 changed
- core ×1: config/index.ts (-5)
- ui-pentest ×4: src/server.ts (+1), autonomous/orchestrator.ts (+179), config/page.tsx (+4), data/app-nav.ts (+2)
- docs ×1: docs/remote-workers-design.md (new)
### · 2026-08-08 06:34:24 UTC · 2 changed
- ui-pentest ×2: autonomous/orchestrator.ts (+5), phases/exploitation.ts (+1)
### · 2026-08-08 06:35:25 UTC · 2 changed
- ui-pentest ×2: src/server.ts (-24), autonomous/orchestrator.ts (+2)
### · 2026-08-08 06:36:43 UTC · 1 changed
- ui-pentest ×1: evasion/page.tsx (+249)
### · 2026-08-08 06:37:35 UTC · 1 changed
- docs ×1: docs/remote-workers-design.md (+36)
### · 2026-08-08 06:39:48 UTC · 4 changed
- core ×2: config/index.ts (M), solver/session.ts (M)
- ui-pentest ×2: autonomous/AutonomousDashboard.tsx (M), lib/api.ts (+34)
### · 2026-08-08 06:42:25 UTC · 4 changed
- ui-pentest ×4: autonomous/orchestrator.ts (M), autonomous/AutonomousDashboard.tsx (M), mcp-servers/evasion.ts (+95), data/app-nav.ts (-1)
### · 2026-08-08 06:43:07 UTC · 2 changed
- ui-pentest ×2: config/page.tsx (+1), __tests__/evasion.test.ts (+90)
### · 2026-08-08 06:44:49 UTC · 2 changed
- ui-pentest ×2: autonomous/orchestrator.ts (+9), __tests__/evasion.test.ts (+4)
### · 2026-08-08 06:52:35 UTC · 11 changed
- core ×3: evasion-workflow/SKILL.md (+13), runtime/runtime.test.ts (+2), tunnel/manager.ts (+10)
- ui-web ×1: runtime/cleanup-dialog.tsx (+38)
- ui-pentest ×7: src/server.ts (+3), remote/worker-registry.ts (new), remote/types.ts (new), remote/worker-agent.ts (new) +3 more
### · 2026-08-08 06:53:36 UTC · 1 changed
- core ×1: runtime/runtime.test.ts (+80)
### · 2026-08-08 06:56:09 UTC · 3 changed
- core ×1: runtime/runtime.test.ts (-1)
- ui-pentest ×2: autonomous/orchestrator.ts (+74), src/autonomous-worker.ts (+15)
### · 2026-08-08 06:59:54 UTC · 47 changed
- core ×20: evolve/store.ts (M), evolve/govern.ts (M), evolve/index.ts (M), evolve/sources.ts (M) +16 more
- ui-web ×1: runtime/cleanup-dialog.tsx (M)
- ui-pentest ×25: src/server.ts (+43), self-healing/watchdog.ts (M), autonomous/orchestrator.ts (+29), phases/exploitation.ts (M) +21 more
- scripts ×1: scripts/build.ts (M)
### · 2026-08-08 07:04:11 UTC · 5 changed
- ui-pentest ×4: src/server.ts (+37), remote/center-routes.ts (new), config/safety-mode.tsx (+131), src/autonomous-worker.ts (-30)
- scripts ×1: scripts/smoke-remote.ts (new)
### · 2026-08-08 07:13:11 UTC · 8 changed
- ui-pentest ×6: autonomous/topology.ts (new), remote/worker-registry.ts (+9), autonomous/AutonomousDashboard.tsx (+3), autonomous/TopologyPage.tsx (new) +2 more
- scripts ×2: scripts/smoke-remote-http.ts (new), scripts/smoke-remote.ts (+1)
### · 2026-08-08 07:13:17 UTC · 8 changed
- ui-pentest ×6: autonomous/topology.ts (new), remote/worker-registry.ts (+9), autonomous/AutonomousDashboard.tsx (+3), autonomous/TopologyPage.tsx (new) +2 more
- scripts ×2: scripts/smoke-remote-http.ts (new), scripts/smoke-remote.ts (+1)
### · 2026-08-08 07:15:30 UTC · 2 changed
- core ×1: tunnel/auth-proxy.ts (+37)
- ui-pentest ×1: remote/worker-registry.ts (M)
### · 2026-08-08 07:16:57 UTC · 1 changed
- ui-pentest ×1: remote/worker-registry.ts (M)
### · 2026-08-08 07:20:34 UTC · 2 changed
- ui-pentest ×1: autonomous/AutonomousDashboard.tsx (+21)
- scripts ×1: scripts/smoke-remote-http.ts (+17)
### · 2026-08-08 07:25:09 UTC · 6 changed
- ui-pentest ×4: src/server.ts (+10), remote/center-routes.ts (+30), remote/worker-registry.ts (+3), autonomous/AutonomousDashboard.tsx (+1)
- scripts ×1: scripts/smoke-remote-http.ts (+5)
- docs ×1: docs/remote-workers-design.md (+8)
### · 2026-08-08 07:29:19 UTC · 4 changed
- ui-pentest ×3: src/server.ts (-15), autonomous/AutonomousDashboard.tsx (+29), ui-pentest/vite.config.ts (+9)
- docs ×1: docs/remote-workers-design.md (+53)
### · 2026-08-08 07:34:29 UTC · 3 changed
- ui-pentest ×2: src/server.ts (+69), src/server-standalone.ts (-8)
- scripts ×1: scripts/run-center.ts (new)
### · 2026-08-08 07:35:49 UTC · 2 changed
- ui-pentest ×2: autonomous/orchestrator.ts (-42), lib/api.ts (+30)
### · 2026-08-08 07:36:05 UTC · 3 changed
- ui-pentest ×3: autonomous/orchestrator.ts (-42), easm/page.tsx (+8), lib/api.ts (+30)
### · 2026-08-08 07:36:49 UTC · 1 changed
- ui-pentest ×1: easm/page.tsx (M)
### · 2026-08-08 07:37:51 UTC · 1 changed
- ui-pentest ×1: easm/page.tsx (+30)
### · 2026-08-08 07:43:29 UTC · 1 changed
- ui-pentest ×1: easm/page.tsx (+58)
### · 2026-08-08 07:43:59 UTC · 1 changed
- scripts ×1: scripts/run-center.ts (+7)
### · 2026-08-08 07:46:00 UTC · 1 changed
- scripts ×1: scripts/run-center.ts (+6)
### · 2026-08-08 07:54:49 UTC · 2 changed
- core ×2: runtime/runtime.ts (+76), runtime/types.ts (+47)
### · 2026-08-08 07:59:54 UTC · 9 changed
- core ×1: runtime/runtime.ts (+239)
- ui-pentest ×6: src/server.ts (+34), remote/center-routes.ts (+31), remote/worker-registry.ts (+3), remote/worker-agent.ts (+10) +2 more
- scripts ×2: scripts/verify-remote-real-center.ts (new), scripts/verify-remote-routing.ts (new)
### · 2026-08-08 08:00:43 UTC · 1 changed
- ui-pentest ×1: reports/page.tsx (M)
### · 2026-08-08 08:03:22 UTC · 1 changed
- ui-pentest ×1: easm/store.ts (+28)
### · 2026-08-08 08:03:34 UTC · 1 changed
- ui-pentest ×1: easm/store.ts (+28)
### · 2026-08-08 08:10:39 UTC · 3 changed
- ui-pentest ×2: autonomous/orchestrator.ts (+140), remote/center-routes.ts (+5)
- scripts ×1: scripts/verify-remote-routing.ts (M)
### · 2026-08-08 08:12:03 UTC · 2 changed
- ui-pentest ×1: autonomous/orchestrator.ts (+18)
- docs ×1: docs/remote-workers-design.md (+2)
### · 2026-08-08 08:13:02 UTC · 1 changed
- ui-pentest ×1: autonomous/orchestrator.ts (-2)
### · 2026-08-08 08:27:51 UTC · 4 changed
- ui-pentest ×4: src/server.ts (+30), easm/page.tsx (+81), lib/api.ts (+5), easm/store.ts (+58)
### · 2026-08-08 08:32:58 UTC · 1 changed
- ui-pentest ×1: runtime/detail-page.tsx (+8)
### · 2026-08-08 08:33:12 UTC · 1 changed
- ui-pentest ×1: runtime/detail-page.tsx (+8)
### · 2026-08-08 08:33:53 UTC · 1 changed
- ui-pentest ×1: runtime/detail-page.tsx (+40)
### · 2026-08-08 08:34:04 UTC · 1 changed
- ui-pentest ×1: runtime/detail-page.tsx (+40)
### · 2026-08-08 08:36:45 UTC · 1 changed
- ui-pentest ×1: runtime/detail-page.tsx (+8)
### · 2026-08-08 08:42:32 UTC · 2 changed
- core ×2: extension/account-guard.ts (+1), extension/scope-guard.ts (+6)
### · 2026-08-08 08:45:36 UTC · 3 changed
- core ×2: extension/account-guard.ts (+7), extension/approval-gate.ts (+5)
- ui-pentest ×1: autonomous/safety-guard.ts (+22)
### · 2026-08-08 08:57:39 UTC · 3 changed
- ui-pentest ×3: autonomous/safety-guard.ts (+58), remote/center-routes.ts (+20), remote/worker-registry.ts (+27)
### · 2026-08-08 09:00:15 UTC · 4 changed
- ui-pentest ×4: remote/center-routes.ts (-2), remote/page.tsx (new), server/evasion.ts (+1), lib/api.ts (+33)
### · 2026-08-08 09:02:03 UTC · 3 changed
- core ×1: builtin/autonomous-pentest.md (M)
- ui-pentest ×2: remote/page.tsx (+115), data/app-nav.ts (+2)
### · 2026-08-08 09:02:30 UTC · 1 changed
- ui-pentest ×1: src/app.tsx (+3)
### · 2026-08-08 09:05:40 UTC · 2 changed
- ui-pentest ×1: src/server.ts (+4)
- scripts ×1: scripts/smoke-remote-ui-routes.ts (new)
### · 2026-08-08 09:11:05 UTC · 1 changed
- docs ×1: docs/remote-workers-design.md (+4)
### · 2026-08-08 09:14:00 UTC · 2 changed
- core ×1: config/index.ts (+14)
- ui-pentest ×1: src/server.ts (+1)
### · 2026-08-08 09:18:36 UTC · 2 changed
- core ×1: extension/approval-gate.test.ts (+6)
- ui-pentest ×1: src/server.ts (+11)
### · 2026-08-08 09:23:37 UTC · 2 changed
- ui-pentest ×2: src/server.ts (+12), autonomous/safety-guard.ts (+422)
### · 2026-08-08 09:24:46 UTC · 1 changed
- ui-pentest ×1: src/server.ts (+4)
### · 2026-08-08 09:26:24 UTC · 1 changed
- ui-pentest ×1: src/server.ts (+1)
### · 2026-08-08 09:45:33 UTC · 1 changed
- ui-pentest ×1: rules/safety-rules.ts (+225)
### · 2026-08-08 10:58:58 UTC · 2 changed
- ui-pentest ×2: src/server.ts (+38), lib/api.ts (+3)
### · 2026-08-08 11:17:21 UTC · 2 changed
- ui-pentest ×2: easm/page.tsx (+28), ui-pentest/vite.config.ts (+11)
### · 2026-08-08 11:29:26 UTC · 4 changed
- core ×1: tunnel/auth-proxy.ts (+15)
- ui-pentest ×3: src/server.ts (-45), runtime/detail-page.tsx (+264), ui-pentest/vite.config.ts (-12)
### · 2026-08-08 11:29:40 UTC · 1 changed
- ui-pentest ×1: src/server.ts (+6)
### · 2026-08-08 11:29:49 UTC · 1 changed
- ui-pentest ×1: src/server.ts (+6)
### · 2026-08-08 13:02:31 UTC · 1 changed
- scripts ×1: scripts/build-ui-pentest-server.ts (new)
### · 2026-08-08 14:15:35 UTC · 5 changed
- ui-pentest ×5: server/evasion.ts (+45), evasion/carriers.ts (new), evasion/store.ts (+1), evasion/types.ts (+35) +1 more
### · 2026-08-08 14:57:10 UTC · 3 changed
- ui-pentest ×3: evasion/page.tsx (+185), server/evasion.ts (+95), lib/api.ts (+58)
### · 2026-08-08 15:24:44 UTC · 4 changed
- core ×1: evasion-workflow/SKILL.md (+14)
- ui-pentest ×3: mcp-servers/evasion.ts (+113), rules/safety-rules.ts (+4), __tests__/evasion.test.ts (+71)
### · 2026-08-08 15:24:52 UTC · 4 changed
- core ×1: evasion-workflow/SKILL.md (+14)
- ui-pentest ×3: mcp-servers/evasion.ts (+113), rules/safety-rules.ts (+4), __tests__/evasion.test.ts (+71)
### · 2026-08-08 16:06:30 UTC · 4 changed
- ui-pentest ×4: src/server.ts (+4), autonomous/builtin-probes.ts (+46), easm/page.tsx (+1), lib/api.ts (+2)
### · 2026-08-08 16:21:11 UTC · 3 changed
- ui-pentest ×3: src/server.ts (M), autonomous/builtin-probes.ts (+5), easm/page.tsx (+11)
### · 2026-08-09 06:09:13 UTC · 5 changed
- ui-pentest ×5: src/server.ts (+71), reports/page.tsx (+15), lib/api.ts (+10), redteam/index.ts (+2) +1 more
### · 2026-08-09 06:18:27 UTC · 5 changed
- core ×1: evasion-workflow/SKILL.md (+1)
- ui-pentest ×4: src/server.ts (+14), easm/page.tsx (+15), mcp-servers/evasion.ts (+1), lib/api.ts (+2)
### · 2026-08-09 06:56:54 UTC · 3 changed
- core ×1: builtin/autonomous-pentest.md (M)
- ui-pentest ×2: autonomous/AutonomousDashboard.tsx (M), runtime/list-page.tsx (M)
### · 2026-08-09 06:58:14 UTC · 1 changed
- core ×1: builtin/autonomous-pentest.md (M)
### · 2026-08-09 07:13:08 UTC · 3 changed
- core ×2: config/index.ts (M), extension/scope-guard.ts (+65)
- ui-pentest ×1: redteam/payload.ts (+1)
### · 2026-08-09 07:19:13 UTC · 1 changed
- core ×1: extension/approval-gate.ts (+32)
### · 2026-08-09 07:41:33 UTC · 1 changed
- core ×1: extension/external-impact-redline.test.ts (new)
### · 2026-08-09 07:53:45 UTC · 1 changed
- core ×1: extension/scope-guard.ts (M)
### · 2026-08-09 08:51:31 UTC · 1 changed
- ui-pentest ×1: src/server.ts (+85)
### · 2026-08-09 09:10:37 UTC · 1 changed
- ui-pentest ×1: src/server.ts (M)
### · 2026-08-09 09:25:43 UTC · 1 changed
- ui-pentest ×1: src/server.ts (M)
### · 2026-08-09 10:00:50 UTC · 1 changed
- ui-pentest ×1: runtime/detail-page.tsx (+32)
### · 2026-08-09 10:50:25 UTC · 1 changed
- ui-pentest ×1: src/server.ts (+3)
### · 2026-08-09 12:18:43 UTC · 1 changed
- ui-pentest ×1: runtime/detail-page.tsx (-53)
### · 2026-08-09 12:26:59 UTC · 1 changed
- ui-pentest ×1: runtime/detail-page.tsx (+25)
### · 2026-08-10 16:38:36 UTC · 9 changed
- core ×3: builtin/auth-server.js (new), builtin/login.html (new), rpc/rpc-server.ts (+32)
- ui-pentest ×6: src/server.ts (+58), monitor/page.tsx (+32), runtime/detail-page.tsx (+73), runtime/list-page.tsx (+71) +2 more
### · 2026-08-10 16:43:47 UTC · 7 changed
- ui-web ×4: src/server.js (del), dist-test/index.html (del), dist-test/index-prym8kkf.css (del), dist-test/index-dw2r2wk9.js (del)
- ui-pentest ×1: ui-pentest/__cls-probe.ts (del)
- docs ×2: proofs/ai-block-proof.html (new), proofs/ai-approval-proof.html (new)
### · 2026-08-10 16:47:01 UTC · 1 changed
- root ×1: .gitignore (+9)
### · 2026-08-10 16:57:23 UTC · 8 changed
- ui-pentest ×5: curiosity/scoring.ts (new), curiosity/types.ts (new), curiosity/curiosity-engine.ts (new), curiosity/ledger.ts (new) +1 more
- scripts ×1: scripts/check-no-directory-imports.ts (new)
- root ×2: package.json (-1), .gitignore (+14)
### · 2026-08-10 17:08:49 UTC · 8 changed
- ui-pentest ×8: autonomous/orchestrator.ts (+53), curiosity/types.ts (M), curiosity/curiosity-engine.ts (+3), curiosity/ledger.test.ts (new) +4 more
### · 2026-08-10 17:14:13 UTC · 1 changed
- ui-pentest ×1: autonomous/orchestrator.ts (+42)
### · 2026-08-11 红队成果报告(v1) 落地 + 补弱 · ui-pentest ×14
- ui-pentest ×14: report/redteam/{types,store,tool-registry,stage-infer,workspace,probe-links,fingerprint,summary,cvss,builder,payload,index}.ts (new, 11 个), src/server.ts (+assembleRedteamPayload route /api/report/redteam/generate), src/easm/store.ts (target_meta DDL + getSharedDb), src/lib/api.ts (reports.generateRedteam), components/reports/page.tsx (红队成果报告(v1) 按钮)
- 8 节：成果基本信息/目标资产信息(含网络域归属 互联网|办公网|业务网|生产网 + 系统版本截图)/攻击摘要(LLM→fallback)/攻击阶段进度(7 步 killchain)/使用工具(bash/curl 黑名单不算)/攻击样本/攻击过程分步骤(含截图内联)/结论与修复建议。
- 补弱(2026-08-11)：(1) inferCurrentStage 首参改 `SolverSessionReportData | null`——不存在的 solverId 不再 throw，出 9.5KB 占位 8 节报告；(2) `<title>`/h1 的 oneLine 防字面 `\n` 混入；(3) payload.ts 补 `import { resolve } from "path"`。
- 端到端烟雾(WSL native bun)：solver 42e93f51 → 306KB HTML，5 工具，178 步，8 节齐；bad-id 不抛。
### · 2026-08-10 17:37:40 UTC · 10 changed
- core ×2: evolve/fitness.ts (+7), evolve/types.ts (+11)
- ui-pentest ×3: curiosity/integration.smoke.test.ts (new), redteam/payload.ts (M), redteam/builder.ts (+3)
- cli ×3: src/main.ts (M), cli/package.json (M), cli/tsconfig.json (-1)
- scripts ×1: scripts/devlog-hook.mjs (-1)
- root ×1: tsconfig.json (-1)
### · 2026-08-10 18:09:07 UTC · 94 changed
- core ×6: builtin/autonomous-pentest.md (+1), config/builtin-assets.generated.ts (+2), references/nps-tunnel-api.md (new), nps-operator/SKILL.md (new) +2 more
- ui-pentest ×12: src/server.ts (M), autonomous/orchestrator.ts (M), mcp-servers/ffuf-fuzzer.ts (+52), mcp-servers/mcp-binary.ts (new) +8 more
- root ×76: AGENTS.md (M), ARCHITECTURE.md (+1), src/server.ts (del), src/index.html (del) +72 more
### · 2026-08-10 18:13:07 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-10 18:23:13 UTC · 1 changed
- ui-pentest ×1: curiosity/evolve-bridge.ts (new)
### · 2026-08-10 18:25:54 UTC · 1 changed
- ui-pentest ×1: curiosity/evolve-bridge.test.ts (new)
### · 2026-08-11 03:03:20 UTC · 621 changed
- core ×568: builtin/kimi-security.md (+9), builtin/autonomous-pentest.md (+11), config/builtin-assets.generated.ts (+52), runtime/compressor.ts (new) +564 more
- ui-pentest ×51: src/server.ts (+2), autonomous/safety-guard.ts (M), autonomous/orchestrator.ts (+13), reporting/generator.ts (new) +47 more
- scripts ×1: scripts/generate-builtin-assets.ts (+6)
- root ×1: ARCHITECTURE.md (+12)
### · 2026-08-11 03:03:25 UTC · 621 changed
- core ×568: builtin/kimi-security.md (+9), builtin/autonomous-pentest.md (+11), config/builtin-assets.generated.ts (+52), runtime/compressor.ts (new) +564 more
- ui-pentest ×51: src/server.ts (+2), autonomous/safety-guard.ts (M), autonomous/orchestrator.ts (+32), reporting/generator.ts (new) +47 more
- scripts ×1: scripts/generate-builtin-assets.ts (+6)
- root ×1: ARCHITECTURE.md (+12)
### · 2026-08-11 03:06:56 UTC · 1 changed
- ui-pentest ×1: autonomous/orchestrator.ts (+45)
### · 2026-08-11 03:08:04 UTC · 1 changed
- ui-pentest ×1: autonomous/orchestrator.ts (+15)
### · 2026-08-11 03:31:45 UTC · 6 changed
- core ×1: config/builtin-assets.generated.ts (M)
- ui-pentest ×5: autonomous/builtin-probes.ts (+11), autonomous/orchestrator.ts (+75), curiosity/anomaly.test.ts (new), curiosity/anomaly.ts (new) +1 more
### · 2026-08-11 03:35:26 UTC · 1 changed
- ui-pentest ×1: autonomous/builtin-probes.ts (+14)
### · 2026-08-11 03:50:11 UTC · 5 changed
- ui-pentest ×4: autonomous/orchestrator.ts (+12), autonomous/feedback-loop.ts (+33), curiosity/anomaly-integration.test.ts (new), curiosity/curiosity-engine.ts (+65)
- root ×1: ARCHITECTURE.md (+246)
### · 2026-08-11 04:01:34 UTC · 1 changed
- ui-pentest ×1: scanners/js-scanner.ts (+8)
### · 2026-08-11 06:05:38 UTC · 1 changed
- ui-pentest ×1: reports/page.tsx (+1)
### · 2026-08-11 07:52:12 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-11 08:48:00 UTC · 8 changed
- core ×1: config/builtin-assets.generated.ts (M)
- ui-pentest ×7: src/server.ts (+26), autonomous/orchestrator.ts (+28), curiosity/config-store.ts (new), config/page.tsx (+2) +3 more
### · 2026-08-11 10:57:13 UTC · 6 changed
- core ×1: config/builtin-assets.generated.ts (M)
- ui-pentest ×5: curiosity/config-store.test.ts (new), curiosity/config-store.ts (+12), code-audit/page.tsx (+468), server/code-audit.ts (+357) +1 more
### · 2026-08-11 11:31:26 UTC · 3 changed
- ui-pentest ×3: code-audit/page.tsx (+38), server/code-audit.ts (+39), lib/api.ts (+14)
### · 2026-08-11 13:18:11 UTC · 7 changed
- core ×1: config/builtin-assets.generated.ts (M)
- ui-pentest ×6: src/server.ts (+132), c2/beacon-store.ts (new), c2/types.ts (+7), c2/aggressor-client.ts (-70) +2 more
### · 2026-08-11 14:56:14 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-11 15:28:07 UTC · 4 changed
- ui-pentest ×4: easm/page.tsx (+5), mcp-servers/mcp-protocol.ts (+48), mcp-servers/httpx-prober.ts (+2), easm/pipeline.ts (+7)
### · 2026-08-11 16:07:13 UTC · 7 changed
- ui-pentest ×7: src/server.ts (+70), autonomous/builtin-probes.ts (+80), easm/page.tsx (+109), lib/api.ts (+27) +3 more
### · 2026-08-11 16:23:47 UTC · 2 changed
- core ×2: config/builtin-assets.generated.ts (M), runtime/runtime.ts (+8)
### · 2026-08-11 16:40:44 UTC · 3 changed
- core ×1: runtime/runtime.ts (+2)
- ui-pentest ×2: src/server.ts (M), server/code-audit.ts (+41)
### · 2026-08-12 04:28:12 UTC · 1 changed
- ui-pentest ×1: server/evasion.ts (+1)
### · 2026-08-12 04:29:25 UTC · 1 changed
- ui-pentest ×1: server/evasion.ts (+12)
### · 2026-08-12 04:30:38 UTC · 1 changed
- ui-pentest ×1: server/evasion.ts (+5)
### · 2026-08-12 04:31:34 UTC · 1 changed
- ui-pentest ×1: server/evasion.ts (+61)
### · 2026-08-12 04:39:54 UTC · 4 changed
- ui-pentest ×4: src/server.ts (+1), evasion/page.tsx (+4), server/evasion.ts (+67), lib/api.ts (+16)
### · 2026-08-12 04:45:03 UTC · 1 changed
- ui-pentest ×1: evasion/page.tsx (+117)
### · 2026-08-12 04:45:08 UTC · 1 changed
- ui-pentest ×1: evasion/page.tsx (+117)
### · 2026-08-12 04:49:15 UTC · 1 changed
- ui-pentest ×1: src/server.ts (+11)
### · 2026-08-12 04:50:15 UTC · 3 changed
- core ×1: evolve/validate.ts (M)
- ui-pentest ×2: server/evolve.ts (M), lib/api.ts (M)
### · 2026-08-12 07:27:13 UTC · 1 changed
- ui-pentest ×1: persistence/recovery.ts (+4)
### · 2026-08-12 13:58:48 UTC · 3 changed
- core ×3: config/types.ts (+11), runtime/runtime.ts (+17), runtime/types.ts (+7)
### · 2026-08-12 14:12:56 UTC · 1 changed
- ui-pentest ×1: cli/safety-respond.ts (del)
### · 2026-08-12 14:27:57 UTC · 2 changed
- ui-pentest ×2: cli/safety-respond.ts (new), scanners/miniapp-scanner.ts (+32)
### · 2026-08-12 14:32:40 UTC · 1 changed
- core ×1: runtime/runtime.ts (-9)
### · 2026-08-12 16:13:51 UTC · 1 changed
- core ×1: runtime/runtime.ts (+27)
### · 2026-08-12 16:17:16 UTC · 2 changed
- core ×1: runtime/runtime.ts (M)
- ui-pentest ×1: ui-pentest/dev.ts (+8)
### · 2026-08-12 16:23:56 UTC · 1 changed
- ui-pentest ×1: ui-pentest/dev.ts (+5)
### · 2026-08-13 02:17:51 UTC · 1 changed
- core ×1: runtime/runtime.ts (+10)
### · 2026-08-13 02:18:27 UTC · 1 changed
- core ×1: runtime/runtime.ts (+72)
### · 2026-08-13 02:24:49 UTC · 2 changed
- core ×2: runtime/runtime.ts (+89), runtime/types.ts (+28)
### · 2026-08-13 02:27:29 UTC · 2 changed
- core ×1: runtime/runtime.ts (+10)
- ui-pentest ×1: src/server.ts (+55)
### · 2026-08-13 02:30:50 UTC · 6 changed
- core ×1: runtime/runtime.ts (+42)
- ui-pentest ×5: src/server.ts (+3), autonomous/orchestrator.ts (+14), runtime/types.ts (+7), runtime/list-page.tsx (+2) +1 more
### · 2026-08-13 02:31:27 UTC · 1 changed
- ui-pentest ×1: runtime/list-page.tsx (+21)
### · 2026-08-13 02:32:41 UTC · 1 changed
- ui-pentest ×1: runtime/ConcurrencyPanel.tsx (new)
### · 2026-08-13 02:47:48 UTC · 373 changed
- core ×295: evolve/fitness.ts (M), evolve/store.ts (M), evolve/govern.ts (M), evolve/types.ts (M) +291 more
- ui-pentest ×67: src/server.ts (+189), self-healing/watchdog.ts (M), autonomous/safety-guard.ts (M), persistence/recovery.ts (M) +63 more
- cli ×3: src/main.ts (M), cli/package.json (M), cli/tsconfig.json (M)
- scripts ×3: scripts/generate-builtin-assets.ts (M), scripts/build.ts (M), scripts/devlog-hook.mjs (M)
- root ×5: AGENTS.md (M), ARCHITECTURE.md (M), package.json (M), tsconfig.json (M) +1 more
### · 2026-08-13 03:26:22 UTC · 2 changed
- core ×1: config/builtin-assets.generated.ts (M)
- ui-pentest ×1: lib/ddddocr-solver.ts (+21)
### · 2026-08-13 06:18:05 UTC · 1 changed
- ui-pentest ×1: runtime/ConcurrencyPanel.tsx (+19)
### · 2026-08-13 14:02:04 UTC · 2 changed
- core ×2: builtin/vuln-mining.md (+11), builtin/autonomous-pentest.md (+23)
### · 2026-08-13 16:40:21 UTC · 9 changed
- ui-pentest ×9: src/server.ts (+6), miniapp/page.tsx (+4), miniapp/UploadZone.tsx (+26), miniapp/TaskDetail.tsx (+17) +5 more
### · 2026-08-14 16:15:04 UTC · 3 changed
- core ×3: builtin/vuln-mining.md (+6), builtin/autonomous-pentest.md (+17), tools/pentest-workspace.ts (+14)
### · 2026-08-14 17:10:44 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-15 06:26:39 UTC · 8 changed
- core ×5: config/types.ts (+39), config/index.ts (+69), extension/scope-match.ts (+11), extension/scope-guard.ts (M) +1 more
- ui-pentest ×3: autonomous/safety-guard.ts (+9), autonomous/builtin-probes.ts (+29), ui-pentest/package.json (+1)
### · 2026-08-15 06:35:07 UTC · 6 changed
- core ×1: extension/scope-guard.ts (+34)
- ui-pentest ×5: src/server.ts (+49), autonomous/orchestrator.ts (+32), config/safety-mode.tsx (+263), config/page.tsx (+1) +1 more
### · 2026-08-15 06:36:03 UTC · 3 changed
- ui-pentest ×3: autonomous/safety-guard.ts (+1), config/safety-mode.tsx (M), data/app-nav.ts (M)
### · 2026-08-15 06:44:11 UTC · 4 changed
- core ×4: config/builtin-assets.generated.ts (M), extension/guard-disabled-bypass.test.ts (+3), extension/scope-match.test.ts (+13), extension/scope-guard.ts (+6)
### · 2026-08-15 06:49:28 UTC · 3 changed
- core ×1: config/builtin-assets.generated.ts (M)
- ui-pentest ×2: nps/types.ts (new), nps/config-store.ts (new)
### · 2026-08-15 06:52:11 UTC · 4 changed
- ui-pentest ×4: nps/store.ts (new), nps/proxy.ts (new), nps/client.ts (new), easm/store.ts (+46)
### · 2026-08-15 07:18:25 UTC · 8 changed
- core ×2: config/builtin-assets.generated.ts (M), nps-operator/SKILL.md (+13)
- ui-pentest ×6: src/server.ts (+153), nps/topology.ts (new), nps/page.tsx (new), lib/api.ts (+96) +2 more
### · 2026-08-15 09:16:53 UTC · 2 changed
- ui-pentest ×2: nps/client.test.ts (new), nps/proxy.ts (-5)
### · 2026-08-15 14:31:36 UTC · 7 changed
- core ×2: builtin/code-audit.md (+5), tools/index.ts (+2)
- ui-pentest ×4: src/server.ts (+1), mcp-servers/mcp-protocol.ts (+62), mcp-servers/sqlmap-runner.ts (M), mcp-servers/vuln-mining.ts (-5)
- docs ×1: docs/new-modules-outline.md (M)
### · 2026-08-15 14:40:46 UTC · 2 changed
- core ×2: builtin/vuln-mining.md (-1), builtin/autonomous-pentest.md (-1)
### · 2026-08-15 14:41:40 UTC · 2 changed
- core ×2: builtin/vuln-mining.md (M), builtin/autonomous-pentest.md (M)
### · 2026-08-15 15:00:22 UTC · 10 changed
- core ×6: mcp/index.ts (+70), config/index.ts (+6), config/builtin-assets.generated.ts (M), extension/tool-classify.ts (-1) +2 more
- ui-pentest ×4: src/server.ts (+23), autonomous/orchestrator.ts (M), config/mcp.tsx (+31), lib/api.ts (+5)
### · 2026-08-15 15:06:07 UTC · 1 changed
- ui-pentest ×1: config/mcp.tsx (+24)
### · 2026-08-16 06:17:21 UTC · 2 changed
- core ×2: prompts/index.ts (+7), config/index.ts (+8)
### · 2026-08-16 06:33:10 UTC · 117 changed
- core ×43: evolve/fitness.ts (M), evolve/store.ts (M), evolve/govern.ts (M), evolve/types.ts (M) +39 more
- ui-pentest ×62: src/server.ts (+95), self-healing/watchdog.ts (M), autonomous/safety-guard.ts (M), persistence/recovery.ts (M) +58 more
- cli ×3: src/main.ts (M), cli/package.json (M), cli/tsconfig.json (M)
- scripts ×3: scripts/generate-builtin-assets.ts (M), scripts/build.ts (M), scripts/devlog-hook.mjs (M)
- docs ×1: docs/new-modules-outline.md (M)
- root ×5: AGENTS.md (M), ARCHITECTURE.md (M), package.json (M), tsconfig.json (M) +1 more
### · 2026-08-16 06:35:40 UTC · 3 changed
- ui-pentest ×3: autonomous/AutonomousDashboard.tsx (+42), miniapp/page.tsx (+17), hooks/useMiniapp.ts (+64)
### · 2026-08-16 07:15:14 UTC · 5 changed
- core ×3: builtin/vuln-mining.md (M), builtin/autonomous-pentest.md (+10), runtime/runtime.ts (+12)
- ui-pentest ×2: src/server.ts (+75), crypto/host-crypto-engine.ts (+1)
### · 2026-08-16 07:25:13 UTC · 113 changed
- core ×42: evolve/fitness.ts (M), evolve/store.ts (M), evolve/govern.ts (M), evolve/types.ts (M) +38 more
- ui-pentest ×59: src/server.ts (M), self-healing/watchdog.ts (M), autonomous/safety-guard.ts (M), persistence/recovery.ts (M) +55 more
- cli ×3: src/main.ts (M), cli/package.json (M), cli/tsconfig.json (M)
- scripts ×3: scripts/generate-builtin-assets.ts (M), scripts/build.ts (M), scripts/devlog-hook.mjs (M)
- docs ×1: docs/new-modules-outline.md (M)
- root ×5: AGENTS.md (M), ARCHITECTURE.md (M), package.json (M), tsconfig.json (M) +1 more
### · 2026-08-16 08:01:15 UTC · 1 changed
- ui-pentest ×1: hooks/useMiniapp.ts (+2)
### · 2026-08-16 15:24:08 UTC · 37 changed
- core ×21: evolve/mount.ts (+8), builtin/autonomous-pentest.md (+1), prompts/index.ts (M), config/builtin-assets.generated.ts (M) +17 more
- ui-pentest ×14: src/server.ts (+97), nps/store.ts (+16), nps/types.ts (+4), nps/page.tsx (+73) +10 more
- scripts ×1: scripts/generate-builtin-assets.ts (+21)
- docs ×1: docs/new-modules-outline.md (M)
### · 2026-08-17 05:20:25 UTC · 2 changed
- ui-pentest ×2: src/server.ts (+15), easm/store.ts (+4)
### · 2026-08-17 11:51:28 UTC · 1 changed
- root ×1: .gitignore (+6)
### · 2026-08-18 07:53:08 UTC · 1 changed
- ui-pentest ×1: miniapp/UploadZone.tsx (+189)
### · 2026-08-18 08:57:57 UTC · 7 changed
- ui-pentest ×7: src/server.ts (+25), miniapp/page.tsx (M), miniapp/TaskDetail.tsx (+9), rules/miniapp-sensitive-rules.ts (+46) +3 more
### · 2026-08-18 12:32:13 UTC · 1 changed
- ui-pentest ×1: lib/miniapp-unpacker.ts (+176)
### · 2026-08-18 15:58:41 UTC · 2 changed
- ui-pentest ×2: lib/miniapp-unpacker.ts (+18), scanners/miniapp-scanner.ts (+25)
### · 2026-08-18 16:45:02 UTC · 1 changed
- ui-pentest ×1: miniapp/UploadZone.tsx (+38)
### · 2026-08-18 17:28:08 UTC · 7 changed
- ui-pentest ×7: src/server.ts (+61), rules/miniapp-sensitive-rules.ts (+369), lib/api.ts (+4), hooks/useMiniapp.ts (+51) +3 more
### · 2026-08-19 03:38:57 UTC · 11 changed
- ui-pentest ×11: src/server.ts (+130), miniapp/page.tsx (+65), miniapp/UploadZone.tsx (+34), miniapp/TaskList.tsx (+59) +7 more
### · 2026-08-19 08:01:31 UTC · 3 changed
- ui-pentest ×3: miniapp/page.tsx (+4), miniapp/TaskList.tsx (+259), hooks/useMiniapp.ts (+88)
### · 2026-08-19 08:58:23 UTC · 1 changed
- ui-pentest ×1: miniapp/TaskList.tsx (+19)
### · 2026-08-19 11:42:45 UTC · 1 changed
- ui-pentest ×1: scanners/miniapp-scanner.ts (+135)
### · 2026-08-19 17:18:16 UTC · 1 changed
- ui-pentest ×1: scanners/miniapp-scanner.ts (+43)
### · 2026-08-19 17:20:45 UTC · 1 changed
- ui-pentest ×1: scanners/miniapp-scanner.ts (M)
### · 2026-08-19 17:34:33 UTC · 1 changed
- ui-pentest ×1: miniapp/TaskList.tsx (+5)
### · 2026-08-20 02:37:40 UTC · 1 changed
- ui-pentest ×1: lib/miniapp-unpacker.ts (+102)
### · 2026-08-20 03:16:37 UTC · 1 changed
- ui-pentest ×1: lib/miniapp-unpacker.ts (+7)
### · 2026-08-20 03:29:31 UTC · 5 changed
- ui-pentest ×5: src/server.ts (+41), miniapp/page.tsx (+26), miniapp/TaskList.tsx (+38), lib/api.ts (+10) +1 more
### · 2026-08-20 04:23:17 UTC · 10 changed
- core ×3: runtime/runtime.ts (+93), runtime/types.ts (+7), runtime/concurrency-slot.test.ts (new)
- ui-pentest ×7: src/server.ts (+269), runtime/ConcurrencyPanel.tsx (+1), miniapp/page.tsx (+18), miniapp/TaskList.tsx (+39) +3 more
### · 2026-08-20 04:33:18 UTC · 25 changed
- core ×9: evolve/index.ts (M), config/types.ts (M), config/index.ts (M), config/builtin-assets.generated.ts (M) +5 more
- ui-pentest ×16: src/server.ts (M), autonomous/safety-guard.ts (M), runtime/ConcurrencyPanel.tsx (M), runtime/detail-page.tsx (M) +12 more
### · 2026-08-20 08:46:14 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-20 09:41:51 UTC · 5 changed
- core ×4: config/builtin-assets.generated.ts (M), runtime/queued-launch-rehydrate.test.ts (new), runtime/runtime.ts (+131), runtime/queued-launch-store.ts (new)
- ui-pentest ×1: src/server.ts (+31)
### · 2026-08-22 04:12:09 UTC · 3 changed
- ui-pentest ×3: miniapp/page.tsx (+43), miniapp/TaskList.tsx (+42), hooks/useMiniapp.ts (+49)
### · 2026-08-22 04:18:53 UTC · 6 changed
- ui-pentest ×6: src/server.ts (+15), miniapp/page.tsx (+46), lib/api.ts (+9), hooks/useMiniapp.ts (+34) +2 more
### · 2026-08-22 04:40:59 UTC · 2 changed
- ui-pentest ×2: miniapp/page.tsx (+62), miniapp/TaskList.tsx (-1)
### · 2026-08-23 09:11:58 UTC · 6 changed
- ui-pentest ×6: src/server.ts (+4), config/scanners.tsx (+16), miniapp/page.tsx (+5), miniapp/TaskList.tsx (+10) +2 more
### · 2026-08-23 12:56:18 UTC · 14 changed
- core ×1: builtin/autonomous-pentest.md (+29)
- ui-pentest ×13: src/server.ts (-25), nps/mine-launcher.ts (new), nps/store.ts (+165), nps/types.ts (+53) +9 more
### · 2026-08-23 13:39:34 UTC · 2 changed
- ui-pentest ×2: nps/handoff-watcher.ts (M), __tests__/handoff.test.ts (-20)
### · 2026-08-23 14:11:54 UTC · 5 changed
- ui-pentest ×5: nps/proxy.ts (M), nps/handoff-watcher.ts (+1), nps/tunnel-action.ts (+1), nps/page.tsx (-1) +1 more
### · 2026-08-23 14:45:36 UTC · 2 changed
- core ×1: config/builtin-assets.generated.ts (M)
- ui-pentest ×1: nps/tunnel-action.ts (+10)
### · 2026-08-23 18:52:22 UTC · 18 changed
- ui-pentest ×12: src/server.ts (+27), autonomous/orchestrator.ts (+99), autonomous/AutonomousDashboard.tsx (+147), tactical/TacticalPackManager.tsx (new) +8 more
- scripts ×1: scripts/gen-codeindex.ts (new)
- docs ×3: docs/files.md (new), docs/symbols.md (new), docs/code-index.md (new)
- root ×2: AGENTS.md (+10), CLAUDE.md (+9)
### · 2026-08-23 19:31:50 UTC · 1 changed
- ui-pentest ×1: data/tactical-instructions.ts (+20)
### · 2026-08-23 20:33:27 UTC · 1 changed
- ui-pentest ×1: autonomous/orchestrator.ts (M)
### · 2026-08-23 20:47:02 UTC · 3 changed
- ui-pentest ×3: autonomous/priority-queue.ts (+15), autonomous/orchestrator.ts (+9), autonomous/task-manager.ts (+35)
### · 2026-08-23 21:03:05 UTC · 3 changed
- ui-pentest ×3: src/server.ts (M), autonomous/orchestrator.ts (-5), autonomous/AutonomousDashboard.tsx (+2)
### · 2026-08-24 05:10:24 UTC · 5 changed
- ui-pentest ×5: src/server.ts (+16), autonomous/orchestrator.ts (+46), autonomous/feedback-loop.ts (+2), remote/worker-registry.ts (+13) +1 more
### · 2026-08-24 05:18:21 UTC · 4 changed
- ui-pentest ×4: src/server.ts (+15), autonomous/orchestrator.ts (-1), autonomous/AutonomousDashboard.tsx (+42), lib/api.ts (+2)
### · 2026-08-24 05:21:07 UTC · 1 changed
- ui-pentest ×1: autonomous/orchestrator.ts (+1)
### · 2026-08-24 05:40:59 UTC · 1 changed
- ui-pentest ×1: autonomous/orchestrator.ts (+44)
### · 2026-08-24 05:59:19 UTC · 1 changed
- ui-pentest ×1: autonomous/orchestrator.ts (-4)
### · 2026-08-24 08:33:48 UTC · 2 changed
- ui-pentest ×2: src/server.ts (+3), src/autonomous-worker.ts (+4)
### · 2026-08-24 09:27:18 UTC · 12 changed
- core ×1: runtime/runtime.ts (+20)
- ui-pentest ×11: src/server.ts (+381), autonomous/priority-queue.ts (+47), autonomous/orchestrator.ts (+14), autonomous/task-manager.ts (+36) +7 more
### · 2026-08-24 10:57:50 UTC · 4 changed
- core ×1: builtin/autonomous-pentest.md (+2)
- ui-pentest ×3: autonomous/orchestrator.ts (+24), autonomous/task-manager.ts (+18), scripts/_tsc-check.ts (new)
### · 2026-08-24 11:07:03 UTC · 2 changed
- ui-pentest ×2: src/server.ts (+16), scan/InterfaceScanner.tsx (+37)
### · 2026-08-24 11:10:51 UTC · 1 changed
- ui-pentest ×1: scan/InterfaceScanner.tsx (+35)
### · 2026-08-24 11:30:42 UTC · 1 changed
- core ×1: builtin/autonomous-pentest.md (M)
### · 2026-08-24 11:36:56 UTC · 1 changed
- ui-pentest ×1: autonomous/orchestrator.ts (+13)
### · 2026-08-24 12:10:00 UTC · 6 changed
- ui-pentest ×6: src/server.ts (+17), autonomous/orchestrator.ts (+41), autonomous/task-manager.ts (+17), scan/InterfaceScanner.tsx (M) +2 more
### · 2026-08-24 12:21:40 UTC · 2 changed
- ui-pentest ×2: autonomous/task-manager.ts (+3), scan/InterfaceScanner.tsx (+30)
### · 2026-08-24 13:33:06 UTC · 6 changed
- ui-pentest ×6: src/server.ts (+99), autonomous/orchestrator.ts (+10), autonomous/AutonomousDashboard.tsx (+72), server/vuln-sites-export.ts (new) +2 more
### · 2026-08-24 13:34:39 UTC · 3 changed
- ui-pentest ×3: src/server.ts (+29), autonomous/AutonomousDashboard.tsx (+26), lib/api.ts (M)
### · 2026-08-24 13:35:36 UTC · 1 changed
- ui-pentest ×1: autonomous/AutonomousDashboard.tsx (+13)
### · 2026-08-24 13:41:34 UTC · 1 changed
- ui-pentest ×1: server/vuln-sites-export.ts (+48)
### · 2026-08-24 14:12:21 UTC · 4 changed
- ui-pentest ×4: src/server.ts (+16), scan/InterfaceScanner.tsx (+80), lib/api.ts (+9), scanners/batch-store.ts (+28)
### · 2026-08-24 14:37:20 UTC · 8 changed
- ui-pentest ×8: src/server.ts (+249), autonomous/orchestrator.ts (+81), autonomous/task-manager.ts (+31), scan/InterfaceScanner.tsx (+119) +4 more
### · 2026-08-24 14:46:47 UTC · 4 changed
- ui-pentest ×4: src/server.ts (+33), persistence/recovery.ts (+7), autonomous/orchestrator.ts (+55), src/autonomous-worker.ts (+36)
### · 2026-08-24 14:59:29 UTC · 3 changed
- ui-pentest ×3: src/server.ts (+55), autonomous/AutonomousDashboard.tsx (+225), lib/api.ts (+20)
### · 2026-08-24 15:20:44 UTC · 1 changed
- ui-pentest ×1: scan/InterfaceScanner.tsx (M)
### · 2026-08-24 15:38:32 UTC · 3 changed
- ui-pentest ×3: src/server.ts (+75), scan/InterfaceScanner.tsx (+26), lib/api.ts (+7)
### · 2026-08-24 17:26:58 UTC · 1 changed
- ui-pentest ×1: scan/InterfaceScanner.tsx (+49)
### · 2026-08-25 04:03:37 UTC · 4 changed
- ui-pentest ×4: src/server.ts (+73), scan/InterfaceScanner.tsx (+25), easm/page.tsx (+9), lib/api.ts (+7)
### · 2026-08-25 04:31:19 UTC · 7 changed
- core ×1: builtin/autonomous-pentest.md (M)
- ui-pentest ×6: src/server.ts (+19), scan/InterfaceScanner.tsx (+19), server/vuln-sites-export.ts (+6), lib/api.ts (+1) +2 more
### · 2026-08-25 05:01:31 UTC · 3 changed
- ui-pentest ×3: src/server.ts (+74), runtime/list-page.tsx (+92), lib/api.ts (+16)
### · 2026-08-25 05:03:37 UTC · 3 changed
- ui-pentest ×3: src/server.ts (+4), redteam/types.ts (+32), redteam/payload.ts (+2)
### · 2026-08-25 05:53:36 UTC · 6 changed
- ui-pentest ×6: src/server.ts (+42), reports/page.tsx (+115), server/reproduce.ts (new), lib/api.ts (+15) +2 more
### · 2026-08-25 06:06:30 UTC · 1 changed
- ui-pentest ×1: server/reproduce.ts (M)
### · 2026-08-25 06:19:11 UTC · 30 changed
- core ×15: evolve/fitness.ts (del), evolve/ingest-util.ts (del), evolve/mount.ts (del), evolve/store.ts (del) +11 more
- ui-tui ×4: src/solver-app.ts (del), src/index.ts (del), ui-tui/package.json (del), ui-tui/tsconfig.json (del)
- libs ×11: src/server.ts (del), ui/index.html (del), ui/app.css (del), ui/app.ts (del) +7 more
### · 2026-08-25 06:31:48 UTC · 30 changed
- core ×15: evolve/fitness.ts (new), evolve/ingest-util.ts (new), evolve/mount.ts (new), evolve/store.ts (new) +11 more
- ui-tui ×4: src/solver-app.ts (new), src/index.ts (new), ui-tui/package.json (new), ui-tui/tsconfig.json (new)
- libs ×11: src/server.ts (new), ui/index.html (new), ui/app.css (new), ui/app.ts (new) +7 more
### · 2026-08-25 08:20:37 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-25 08:31:35 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
### · 2026-08-25 08:47:09 UTC · 1 changed
- core ×1: config/builtin-assets.generated.ts (M)
