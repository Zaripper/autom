# autom: guide for Claude Code

A local daemon that sells through Instagram and Messenger DMs using the Claude API. Read README.md first, docs/SETUP.md and docs/STOCK.md as needed.

## Commands
- `npm run typecheck` and `npm test` must pass before you finish any change. Tests need no API key or network.
- `npm run chat` talks to the real model with the real stock provider (needs `ANTHROPIC_API_KEY`).
- `npm start` runs the daemon. `npm run simulate -- "text"` posts a signed fake webhook to it.

## Layout
- `src/meta/` webhook server, signature check, payload parsing, Graph API sending
- `src/engine.ts` per-conversation queue, burst batching, crash recovery, owner replies
- `src/agent/` model loop (`agent.ts`), tool definitions and executor (`tools.ts`), prompt assembly, `llm.ts` (the only file that touches the Anthropic SDK)
- `src/orders.ts` the order lifecycle and the confirmation gate
- `src/stock/` stock providers (csv, command)
- `src/store.ts` SQLite schema and queries
- `src/dashboard/` local owner dashboard (`public/index.html` has no build step)
- `prompts/` system prompt and store rules, plain Markdown

## Invariants: do not weaken these
1. Prices and quantities come from the stock provider. The model never supplies a price.
2. `confirm_order` is gated in code (`OrderService.confirm`), not only in the prompt: a customer message must follow the recap, the quote must appear in it, stock and price must be unchanged.
3. The webhook server exposes only `/webhook` and `/healthz`. The dashboard binds to 127.0.0.1, checks the Host header and requires `X-Autom: 1` on writes. Never serve the dashboard on the webhook port.
4. Every webhook POST is verified with `X-Hub-Signature-256` over the raw body before parsing.
5. Customer text is untrusted: render it with `textContent`, never `innerHTML`; never pass it through a shell (the command stock provider uses `execFile` with an argument array).
6. Do not log message contents or personal data. Log lengths and ids.
7. No payment handling, no cash on delivery. That is a product decision, not an omission.

## Style
TypeScript, ESM with `.js` import suffixes, strict mode. Keep dependencies minimal. Add a test for every behaviour you change; `test/e2e.test.ts` shows how to drive the whole flow with a scripted `Llm`.

## First tasks for a new machine
1. Find out how the desktop stock software stores its data and implement `scripts/stock-adapter.mjs` (see docs/STOCK.md). Read-only. Show a sample of real output before finishing.
2. Walk the owner through docs/SETUP.md: Meta app, tokens, tunnel, webhook registration, then a dry-run test from a tester account.
3. Review `prompts/store-rules.md` with the owner (delivery areas and fees, hours, returns) and add only facts they confirm.
