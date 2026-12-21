# autom

A daemon that answers Instagram and Messenger direct messages as a sales assistant, powered by Claude.
It finds products in your stock, collects the customer's name, phone and delivery address, gets an explicit
confirmation of the order recap, and puts the finished order in a local dashboard and your terminal.

- Replies in the language the customer starts with (French, English, Arabic, Darija in either script).
- Prices and stock come from your stock software, never from the model.
- No payment handling and no cash on delivery: the team follows up after confirmation.
- Runs on your own machine. The dashboard is only reachable from that machine.

```
Instagram / Messenger
        |  (webhook, signature verified)
        v
  [ tunnel ] --> webhook server :3000 --> engine --> Claude (tools) --> stock provider
                                            |                |
                                            v                +--> propose_order / confirm_order
                                        SQLite  <------------+        (confirmation gate)
                                            |
                          dashboard 127.0.0.1:3001  +  terminal order slips
```

## Quick start (no Meta account needed)

```bash
npm install
cp .env.example .env        # add ANTHROPIC_API_KEY
npm run chat                # talk to the assistant as if you were a customer
npm test                    # 33 tests, no API key needed
```

Then follow [docs/SETUP.md](docs/SETUP.md) to connect Meta, and [docs/STOCK.md](docs/STOCK.md) to connect your stock software.

## Commands

| Command | What it does |
| --- | --- |
| `npm start` | Run the daemon (webhook, assistant, dashboard) |
| `npm run chat` | Chat with the assistant in the terminal, using your real stock data |
| `npm run simulate -- "hello" --platform instagram` | Send a signed fake customer message to the running daemon |
| `npm run orders` | Print confirmed orders in the terminal (`-- all` for every status) |
| `npm run typecheck`, `npm test` | Checks |

## How an order is protected

1. `propose_order` prices every line from the stock system and saves a draft. Nothing is final.
2. The customer sees the recap and answers.
3. `confirm_order` only works if the customer has written a message after the recap, the quoted words really appear in it,
   and stock and prices are unchanged. Otherwise the model gets an error and has to ask again.
4. Complaints, refunds and anything the assistant cannot answer from tools or `prompts/store-rules.md` are handed to you:
   the chat shows "Needs you" in the dashboard and the assistant stops replying there.

## Customising

- Tone and behaviour: `prompts/system.md`
- Business facts the assistant may state (delivery, hours, returns): `prompts/store-rules.md`. It is told to say nothing about
  these unless they are written there.
