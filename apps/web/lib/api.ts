// The pages' calls to this app's API. A failed call throws RequestError with
// the server's plain-language message, so a page can show it as it is.

export class RequestError extends Error {
  /** The HTTP status, or 0 when the server couldn't be reached. */
  readonly status: number;
  /** The API's error code, such as "expired" or "bad_signature". */
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "RequestError";
    this.status = status;
    this.code = code;
  }
}

export function getJson<T>(path: string): Promise<T> {
  return request<T>(path, { cache: "no-store" });
}

export function postJson<T>(path: string, body: unknown = {}): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new RequestError(0, "offline", "We couldn't reach the server. Check your connection, then try again.");
  }
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const body = (typeof json === "object" && json !== null ? json : {}) as { error?: unknown; code?: unknown };
    throw new RequestError(
      response.status,
      typeof body.code === "string" ? body.code : "unknown",
      typeof body.error === "string"
        ? body.error
        : `The server couldn't do that (error ${response.status}). Try again in a moment.`,
    );
  }
  if (json === null) {
    throw new RequestError(response.status, "bad_response", "The server sent an answer we couldn't read. Try again.");
  }
  return json as T;
}
