import {
  connectRealtimeServer,
  createRealtimeClientSecret,
  type RealtimeClientSecret,
  type RealtimeClientSecretOptions,
  type RealtimeConnection,
  type RealtimeConnectOptions,
} from "../lib/realtime.js";
import { ClientSDK } from "../lib/sdks.js";

export class RealtimeClientSecrets extends ClientSDK {
  /** Creates a short-lived secret a browser can use to open one Realtime session. Call it from a trusted server. */
  create(request: RealtimeClientSecretOptions): Promise<RealtimeClientSecret> {
    return createRealtimeClientSecret(this._options, request);
  }
}

export class Realtime extends ClientSDK {
  private _clientSecrets?: RealtimeClientSecrets;
  get clientSecrets(): RealtimeClientSecrets {
    return (this._clientSecrets ??= new RealtimeClientSecrets(this._options));
  }

  /** Opens a Realtime WebSocket session with the client's API key. Use it from a trusted server. */
  connect(request: RealtimeConnectOptions): Promise<RealtimeConnection> {
    return connectRealtimeServer(this._options, request);
  }
}
