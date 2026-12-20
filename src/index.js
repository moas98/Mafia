import { DurableObject } from "cloudflare:workers";

const INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;
const CONTAINER_PORT = 3000;

export class MafiaContainer extends DurableObject {
  starting;

  constructor(ctx, env) {
    super(ctx, env);

    if (ctx.container?.running) {
      void ctx.blockConcurrencyWhile(() =>
        ctx.container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS)
      );
    }
  }

  async fetch(request) {
    this.starting ??= this.startAndWaitForPort().finally(() => {
      this.starting = undefined;
    });
    await this.starting;

    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";

    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");

    return this.ctx.container
      .getTcpPort(CONTAINER_PORT)
      .fetch(forwarded);
  }

  async startAndWaitForPort() {
    const container = this.ctx.container;

    if (!container.running) {
      container.start({
        image: container.images.base,
        instance: "lite",
        enableInternet: false
      });
    }

    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
    const port = container.getTcpPort(CONTAINER_PORT);
    let lastError;

    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const response = await port.fetch("http://container/health", {
          signal: AbortSignal.timeout(1000)
        });
        await response.body?.cancel();

        if (!response.ok) {
          throw new Error(`Health check returned ${response.status}`);
        }
        return;
      } catch (error) {
        lastError = error;
        await scheduler.wait(200);
      }
    }

    throw new Error("Mafia container did not become ready", {
      cause: lastError
    });
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const container = ctx.exports?.MAFIA_CONTAINER;

    if (container) {
      return container.getByName("production").fetch(request);
    }

    // Wrangler compatibility fallback for bindings exposed without ctx.exports.
    const id = env.MAFIA_CONTAINER.idFromName("production");
    const stub = env.MAFIA_CONTAINER.get(id);
    return stub.fetch(request);
  }
};
