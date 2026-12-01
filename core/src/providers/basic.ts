export abstract class BasicProvider {
  url: string;

  protected apikey: string;
  protected requestTimeoutMs = 60_000;

  constructor(url: string, apikey: string, requestTimeoutMs?: number) {
    this.url = url;
    // TODO: secure storage
    this.apikey = apikey;
    if (requestTimeoutMs !== undefined) this.requestTimeoutMs = requestTimeoutMs;
  }

  protected format(content: string): string {
    return content
      .normalize("NFC")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // Sobrecarga 1: Cuando stream es true, retorna Promise<Response>
  protected async _fetcher(
    path: `/${string}`,
    init?: RequestInit & { timeout?: number },
    stream?: true,
  ): Promise<Response>;

  // Sobrecarga 2: Cuando stream es false (o por defecto), retorna el JSON parseado Promise<T>
  protected async _fetcher<T>(
    path: `/${string}`,
    init?: RequestInit & { timeout?: number },
    stream?: false,
  ): Promise<T>;

  // Sobrecarga 3: Firma genérica/comodín para cuando se pasa un booleano dinámico (ej. variable let)
  protected async _fetcher<T>(
    path: `/${string}`,
    init?: RequestInit & { timeout?: number },
    stream?: boolean,
  ): Promise<Response | T>;

  // `init.signal` travels to fetch untouched. A rejection caused by it is
  // re-thrown as the signal's own reason, because fetch rejects with a fresh
  // DOMException("AbortError") that says nothing about who cancelled or why.
  // An abort is never retried here: whether to retry belongs to the caller.
  protected async _fetcher<T>(
    path: `/${string}`,
    init: RequestInit & { timeout?: number } = {},
    stream: boolean = false,
  ): Promise<T | Response> {
    const { timeout, signal, ...rest } = init;
    const timeoutMs = timeout ?? this.requestTimeoutMs;
    const controller = new AbortController();
    const timeoutReason = new Error(`Request timed out after ${timeoutMs}ms`);
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const abortFromCaller = () => controller.abort(signal?.reason);
    const abortFromTimeout = () => {
      timedOut = true;
      controller.abort(timeoutReason);
    };

    if (signal) {
      if (signal.aborted) abortFromCaller();
      else signal.addEventListener("abort", abortFromCaller, { once: true });
    }
    if (timeoutMs > 0) timer = setTimeout(abortFromTimeout, timeoutMs);

    let response: Response;

    try {
      response = await fetch(`${this.url}${path}`, {
        ...rest,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${this.apikey}`,
          "Content-Type": "application/json",
        },
      });
    } catch (err) {
      if (timedOut) throw timeoutReason;
      if (signal?.aborted) throw signal.reason ?? err;
      if (controller.signal.aborted) throw controller.signal.reason ?? err;
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", abortFromCaller);
    }

    if (!response.ok) {
      const body = await response
        .clone()
        .text()
        .catch(() => "");
      throw new Error(
        body
          ? `Gateway ${response.status}: ${body}`
          : `Gateway ${response.status} ${response.statusText}`.trim(),
      );
    }

    if (stream) return response;
    return response.json() as Promise<T>;
  }
}
