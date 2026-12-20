# WebSocket Production Fix

## What changed

- The browser now connects to the dedicated WebSocket path `/ws`.
- The Node server explicitly accepts WebSocket upgrades only at `/ws`.
- A `GET /health` endpoint reports server and WebSocket availability.
- Static JavaScript and HTML responses use `no-store` caching to prevent stale WebSocket URLs.

## Deployment

The hosting reverse proxy must forward WebSocket upgrades for `/ws` to the Node process and support WebSocket connections. The Node process uses `PORT` from the environment and listens on all interfaces.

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
