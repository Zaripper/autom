# Setup

Meta changes its dashboards and permission names regularly. Where this guide and developers.facebook.com disagree, trust Meta.

## 1. Install and test locally

1. Install Node.js 20.12 or newer.
2. `npm install`, then `cp .env.example .env`.
3. Create an API key at console.anthropic.com, add credit, and put the key in `ANTHROPIC_API_KEY`.
   The daemon calls the Claude API for every customer message. This is billed per use and is separate from a Claude Code subscription.
4. `npm run chat` and try a full order against the sample stock (`data/stock.sample.csv`).

## 2. Connect your stock

See [STOCK.md](STOCK.md). Do this before going live so prices and availability are real.

## 3. Create the Meta app

1. developers.facebook.com, create an app of type Business.
2. **Messenger**: add the Messenger product, connect your Facebook Page, generate a Page access token
   (permission `pages_messaging`) and put it in `MESSENGER_PAGE_TOKEN`.
3. **Instagram**: your Instagram account must be a professional (business or creator) account.
   - Instagram API with Instagram Login (no Facebook Page needed): add the Instagram product, add your account,
     generate a token with `instagram_business_basic` and `instagram_business_manage_messages`, put it in `INSTAGRAM_TOKEN`.
   - If your Instagram account is linked to a Facebook Page and you prefer that route, use the Page token with
     `INSTAGRAM_API_BASE=https://graph.facebook.com` and the `instagram_manage_messages` permission.
   - In the Instagram app, enable "Allow access to messages" under message controls / connected tools, otherwise nothing is delivered.
4. App settings > Basic: copy the **App secret** into `META_APP_SECRET`. If the Instagram product shows its own app secret, put it in `INSTAGRAM_APP_SECRET`.
5. Invent a long random string for `META_VERIFY_TOKEN`.

## 4. Give Meta a public address (tunnel)

Your machine is not reachable from the internet, so a tunnel forwards Meta's webhooks to port 3000.
Only the webhook port should be tunnelled. The dashboard stays on `127.0.0.1:3001` and must never be tunnelled.

- Cloudflare Tunnel: `cloudflared tunnel --url http://localhost:3000` gives a random address that changes on every run.
  For a stable address use a named tunnel on a domain you own.
- ngrok: works too; use a static domain so the address never changes.

The address must be stable, because you register it with Meta once.

## 5. Register the webhook

1. Start the daemon: `npm start` (keep `DRY_RUN=true` for now).
2. In your Meta app, set the callback URL to `https://<your-tunnel-address>/webhook` and the verify token to your `META_VERIFY_TOKEN`.
   Meta calls `GET /webhook` and the daemon answers the challenge.
3. Subscribe to the `messages` field for Messenger (Page) and for Instagram.
4. While the app is in development mode, only people with a role on the app (admin, developer, tester) can message the bot.
   Use a second account with a tester role to try it.
5. Send a message from that account. The terminal shows `customer message received` and, in dry-run, the reply it would have sent.

## 6. Go live

1. Set `DRY_RUN=false`, restart.
2. For real customers, switch the Meta app to live mode. Meta usually requires App Review for the messaging permissions
   (advanced access) and may ask for business verification. Plan time for this.
3. Read `prompts/system.md` and `prompts/store-rules.md` once more and run a few test orders through `npm run chat`.

## 7. Keep it running

The daemon must stay on, as must the tunnel. pm2 works on Windows, macOS and Linux:

```bash
npm install -g pm2
pm2 start npm --name autom -- start
pm2 save
```

Run the tunnel as a service too (`cloudflared service install`, or your ngrok equivalent).
If the daemon is off, Meta retries for a while and then drops messages. Messages that arrive and were stored but not
answered are answered automatically on the next start.

## Limits worth knowing

- You can only reply within 24 hours of the customer's last message. The dashboard refuses manual replies outside that window.
- Instagram messages are capped at 1000 bytes. Longer replies are split automatically.
- Customer photos and voice notes are not understood yet. The assistant asks the customer to describe them in words.
- Stock is not decremented by autom. Two customers can confirm the last unit within minutes of each other; availability is re-checked at confirmation, so update your stock software when you fulfil an order.
