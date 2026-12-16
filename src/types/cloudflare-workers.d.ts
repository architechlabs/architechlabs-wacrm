declare module 'cloudflare:workers' {
  export interface DurableObjectState {
    acceptWebSocket(ws: WebSocket, tags?: string[]): void;
    getWebSockets(tag?: string): WebSocket[];
    setWebSocketAutoResponse(maybeReqResp?: WebSocketRequestResponsePair): void;
    waitUntil(promise: Promise<unknown>): void;
  }

  export class DurableObject<Env = unknown> {
    protected ctx: DurableObjectState;
    protected env: Env;
    constructor(ctx: DurableObjectState, env: Env);
  }
}

declare class WebSocketPair {
  0: WebSocket;
  1: WebSocket;
  constructor();
}

declare class WebSocketRequestResponsePair {
  constructor(request: string, response: string);
}

interface WebSocket {
  serializeAttachment?(value: unknown): void;
  deserializeAttachment?(): unknown;
}

interface ResponseInit {
  webSocket?: WebSocket;
}
