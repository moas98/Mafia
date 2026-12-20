# WebSocket Production Fix

## What changed

- The browser connects to the dedicated WebSocket path `/ws`.
- A Cloudflare Durable Object accepts and tracks WebSocket connections.
- The same deployment serves static assets and the `/health` endpoint.
- The Workers deployment uses the account's Free plan.

## Deployment

Deploy with:

```bash
npx wrangler deploy
```

After deployment, verify:

```bash
curl https://mafia.mohammedalsaigh.dev/health
```

The expected response contains `"status":"ok"` and `"websocketPath":"/ws"`.

## Testing

```bash
npm ci
npm test
npm start
```

Open `http://localhost:3000/health` and `http://localhost:3000`, then confirm the browser connects to `ws://localhost:3000/ws`.

No database migration is required.
