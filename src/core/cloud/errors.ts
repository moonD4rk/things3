/** CloudError is the base of every failure in talking to Things Cloud; messages never carry credentials. */
export class CloudError extends Error {
  override name = "CloudError";
}

/** CloudAuthError reports credentials Things Cloud rejected; they are never retried. */
export class CloudAuthError extends CloudError {
  override name = "CloudAuthError";
  readonly status: number;

  constructor(status: number) {
    super(`Things Cloud rejected the account credentials (HTTP ${status})`);
    this.status = status;
  }
}

/** CloudHttpError reports an unexpected HTTP status; route names the request with its secrets redacted. */
export class CloudHttpError extends CloudError {
  override name = "CloudHttpError";
  readonly status: number;
  readonly route: string;

  constructor(status: number, route: string) {
    super(`Things Cloud answered HTTP ${status} to ${route}`);
    this.status = status;
    this.route = route;
  }
}

/** CloudProtocolError reports a response whose shape this client does not understand. */
export class CloudProtocolError extends CloudError {
  override name = "CloudProtocolError";
}

/** CloudConflictError reports a commit refused because the history moved past its ancestor. */
export class CloudConflictError extends CloudError {
  override name = "CloudConflictError";

  constructor(ancestorIndex: number) {
    super(
      `Things Cloud refused a commit on top of change ${ancestorIndex}: the history has moved on`,
    );
  }
}
