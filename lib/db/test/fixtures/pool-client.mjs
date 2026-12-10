import { EventEmitter } from "node:events";

// Use the real pg.Pool lifecycle with a synthetic transport. No network or DB.
export class SyntheticClient extends EventEmitter {
  static instances = [];
  static queries = [];
  _queryable = true;
  _ending = false;
  connectionParameters = { password: "private-client-sentinel" };

  constructor() {
    super();
    SyntheticClient.instances.push(this);
  }
  connect(callback) { queueMicrotask(() => callback(null)); }
  end(callback) {
    this._ending = true;
    queueMicrotask(() => { callback?.(); this.emit("end"); });
  }
  query(text, values, callback) {
    SyntheticClient.queries.push(text);
    queueMicrotask(() => {
      if (this.queryError) callback(this.queryError);
      else if (this.connectionError) this.emit("error", this.connectionError);
      else callback(null, { rows: [{ ok: 1 }], rowCount: 1 });
    });
  }
}

export const config = { Client: SyntheticClient, max: 1, idleTimeoutMillis: 0 };
