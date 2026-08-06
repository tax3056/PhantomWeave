---
name: agent-browser
description: Browser automation and CAPTCHA solving. Triggers on "browser", "login", "captcha", "2FA", "verify", "fill form", "screenshot page".
allowed-tools: Bash(npx agent-browser:*)
---

# Browser Automation & CAPTCHA Solver (MCP Tools)

**Use MCP tools directly — they are always available and tightly integrated.**

## Browser Automation (`browser-automation` MCP)

| Tool | Purpose |
|------|---------|
| `browser_navigate(url)` | Navigate to URL, returns page snapshot |
| `browser_snapshot` | Get accessibility snapshot with refs (`@e1`, `@e2`) |
| `browser_click(ref\|selector)` | Click element |
| `browser_fill(ref\|selector, value)` | Clear + fill input |
| `browser_type(ref\|selector, text)` | Type character-by-character (human-like) |
| `browser_screenshot(selector?)` | Capture screenshot, returns base64 PNG |
| `browser_evaluate(js)` | Execute JS in page |
| `browser_wait(type, value)` | Wait for load/selector/text/timeout |
| `browser_get_state(name)` | Save cookies + localStorage to session |
| `browser_load_state(name)` | Restore saved session |
| `browser_close` | Close browser |

## CAPTCHA Solver (`captcha-solver` MCP)

| Tool | Purpose |
|------|---------|
| `captcha_recognize_text(image_b64, lang?, whitelist?)` | OCR text CAPTCHA → `{ text, confidence, method }` |
| `captcha_solve_slide(image_b64)` | Solve slider puzzle via AI Vision |
| `captcha_recognize_click(image_b64)` | Solve click/selection CAPTCHA via AI Vision |
| `captcha_request_human(type, prompt, timeout?)` | **Blocking** — requests human input via UI popup |

## Authenticated Pentest Workflow

```
1. browser_navigate("https://target.com/login")
2. browser_snapshot                    ← find form refs
3. browser_fill("#user", "admin")
4. browser_fill("#pass", "...")
5. [CAPTCHA? → captcha_recognize_text  → if fails 3x → captcha_request_human]
6. [2FA?   → captcha_request_human("sms", "Enter code", 120) → code returned]
7. browser_click("#login")
8. browser_wait("load")
9. browser_get_state("authed-session") ← persist
10. → Continue pentesting (nuclei, ffuf, manual RCE attempts)
```

## Key Rules
- **Always handle CAPTCHAs**: try `captcha_recognize_text` first; if confidence < 70% or fails 3x → `captcha_request_human`
- **Always save session after login** with `browser_get_state` so you can resume
- **`captcha_request_human` blocks execution** until user responds in UI or timeout hits
- **Post-CAPTCHA retry**: resubmit original request with same cookies/body
- **Goal is RCE**: after authentication, focus on file upload, command injection, deserialization, SSRF
