export interface TurnstileClient {
  render(
    element: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      theme: "auto";
      size: "compact" | "normal";
      callback(token: string): void;
      "expired-callback"(): void;
      "error-callback"(): void;
    },
  ): string;
  reset(id: string): void;
  remove(id: string): void;
}

export type ContactMessageCode =
  | "draft-conflict"
  | "draft-unavailable"
  | "verification-ready"
  | "verification-expired"
  | "verification-failed"
  | "verification-offline"
  | "verification-reconnected"
  | "verification-load-failed"
  | "delivery-sending"
  | "delivery-accepted"
  | "delivery-accepted-with-edits"
  | "delivery-client-timeout"
  | "delivery-network-error"
  | "delivery-server-timeout"
  | "delivery-unconfirmed"
  | "delivery-rejected"
  | "delivery-form-unavailable"
  | "delivery-service-unavailable";
export interface ContactDeliveryState {
  state: "idle" | "sending" | "accepted" | "accepted-with-edits" | "error";
  code?: ContactMessageCode;
}

export interface ContactFormOptions {
  form: HTMLFormElement;
  challenge: HTMLElement;
  verificationStatus: HTMLElement;
  deliveryStatus: HTMLElement;
  submitButton: HTMLButtonElement;
  acceptedIndicator: HTMLElement;
  sitekey: string;
  /** Optional consumer presentation strings keyed by stable lifecycle codes. */
  messages?: Partial<Record<ContactMessageCode, string>>;
  action?: string;
  endpoint?: string;
  /** Preserve each site's existing visitor-authored local draft key. */
  draftKey?: string;
  /** False keeps drafts only in the current form; storage is never read or written. */
  persistDraft?: boolean;
  retryVerificationButton?: HTMLButtonElement;
  turnstile?: () => TurnstileClient | undefined;
}

const mounts = new WeakMap<HTMLFormElement, () => void>();
const fields = ["name", "email", "subject", "message"] as const;
const unconfirmed =
  "We could not confirm delivery. Your message may have been accepted. Please wait before retrying. Another attempt may deliver a duplicate.";

/** Native DOM client only; private bindings and server code are outside this entry point. */
export function mountContactForm(options: ContactFormOptions): () => void {
  const previous = mounts.get(options.form);
  if (previous) return previous;
  const { form, challenge, verificationStatus, deliveryStatus, submitButton, acceptedIndicator } =
    options;
  const draftKey = options.draftKey ?? "contact-form-draft";
  const persistDraft = options.persistDraft !== false;
  const retryButton = options.retryVerificationButton;
  if (retryButton) retryButton.type = "button";
  let loader: HTMLScriptElement | undefined;
  const cancelLoader = () => {
    if (!loader) return;
    loader.onload = null;
    loader.onerror = null;
    loader.remove();
    loader = undefined;
  };
  const retryVisible = (visible: boolean) => {
    if (retryButton) retryButton.hidden = !visible;
  };
  retryVisible(false);
  const provider =
    options.turnstile ?? (() => (window as Window & { turnstile?: TurnstileClient }).turnstile);
  let requestId = crypto.randomUUID();
  // Keep only the most recent failed attempt, in memory for this mount.
  let retry: { draft: string; requestId: typeof requestId } | undefined;
  let token = "";
  let widgetId = "";
  let sending = false;
  let disposed = false;
  let widgetGeneration = 0;
  let requestController: AbortController | undefined;
  const events = new AbortController();
  const listener = { signal: events.signal };
  const compact = matchMedia("(max-width: 360px)");
  const message = (code: ContactMessageCode, fallback: string) =>
    options.messages?.[code] ?? fallback;
  let verificationText = "";
  let draftWarning: string | undefined;
  const showVerification = () => {
    verificationStatus.textContent = [verificationText, draftWarning].filter(Boolean).join(" ");
  };
  const setVerification = (code: ContactMessageCode, fallback: string) => {
    verificationText = message(code, fallback);
    showVerification();
  };
  const setDelivery = (
    state: ContactDeliveryState["state"],
    text: string,
    code?: ContactMessageCode,
  ) => {
    deliveryStatus.dataset.contactState = state;
    deliveryStatus.textContent = code ? message(code, text) : text;
    acceptedIndicator.hidden = state !== "accepted";
    form.dataset.contactState = state;
    deliveryStatus.dispatchEvent(
      new CustomEvent<ContactDeliveryState>("contact:delivery-state", {
        bubbles: true,
        composed: true,
        detail: { state, ...(code ? { code } : {}) },
      }),
    );
  };
  deliveryStatus.setAttribute("role", "status");
  deliveryStatus.setAttribute("aria-live", "polite");
  deliveryStatus.setAttribute("aria-atomic", "true");
  verificationStatus.setAttribute("role", "status");
  verificationStatus.setAttribute("aria-live", "polite");
  acceptedIndicator.setAttribute("aria-hidden", "true");
  setDelivery("idle", "");
  const expire = () => {
    token = "";
    submitButton.disabled = true;
  };
  expire();
  const values = () => {
    const data = new FormData(form);
    return Object.fromEntries(fields.map((name) => [name, data.get(name)]));
  };
  // Compare fields to the submission, but preserve the exact text for detecting
  // writes by another tab, including a rewrite with different JSON formatting.
  let lastStoredDraft: { raw: string; snapshot?: string } | null = null;
  const warnDraft = (conflict = false) => {
    draftWarning = conflict
      ? message(
          "draft-conflict",
          "The saved draft changed elsewhere. Copy your changes before leaving this tab.",
        )
      : message(
          "draft-unavailable",
          "Draft storage is unavailable. Copy your changes before leaving this tab.",
        );
    showVerification();
  };
  const restoreDraft = (history: boolean) => {
    try {
      const stored = localStorage.getItem(draftKey);
      lastStoredDraft = stored === null ? null : { raw: stored };
      const draft = stored === null ? {} : JSON.parse(stored);
      if (
        !draft ||
        typeof draft !== "object" ||
        Array.isArray(draft) ||
        fields.some((name) => Object.hasOwn(draft, name) && typeof draft[name] !== "string")
      )
        return warnDraft();
      if (lastStoredDraft) lastStoredDraft.snapshot = JSON.stringify(draft, [...fields]);
      for (const name of fields) {
        const field = form.elements.namedItem(name);
        if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) continue;
        if (typeof draft[name] === "string")
          field.value = draft[name].slice(0, field.maxLength < 0 ? undefined : field.maxLength);
        else if (history && stored === null) field.value = field.defaultValue;
      }
    } catch {
      warnDraft();
    }
  };
  if (persistDraft) {
    restoreDraft(false);
    // Browsers may restore older form fields after pageshow, even without the page cache.
    window.addEventListener(
      "pageshow",
      (event) => {
        const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
        if (!event.persisted && nav?.type !== "back_forward") return;
        const identity = requestId;
        setTimeout(() => {
          if (disposed || sending || draftWarning !== undefined || identity !== requestId) return;
          const before = JSON.stringify(values());
          restoreDraft(true);
          if (before !== JSON.stringify(values())) {
            requestId = crypto.randomUUID();
            setDelivery("idle", "");
          }
        }, 0);
      },
      listener,
    );
  }
  const saveDraft = (edited?: string) => {
    if (!persistDraft) return;
    try {
      // Do not merge separate enquiries or replace a newer draft with stale fields.
      if (localStorage.getItem(draftKey) !== (lastStoredDraft?.raw ?? null)) return warnDraft(true);
      const draft = edited ?? JSON.stringify(values());
      if (draft !== lastStoredDraft?.snapshot) {
        localStorage.setItem(draftKey, draft);
        lastStoredDraft = { raw: draft, snapshot: draft };
      }
      if (draftWarning !== undefined) {
        draftWarning = undefined;
        showVerification();
      }
    } catch {
      warnDraft();
    }
  };
  form.addEventListener(
    "input",
    (event) => {
      const field = event.target;
      if (
        !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) ||
        !fields.some((name) => name === field.name)
      )
        return;
      requestId = crypto.randomUUID();
      if (!sending || form.dataset.contactState === "accepted") setDelivery("idle", "");
      saveDraft();
    },
    listener,
  );
  // Editors can change a field without firing input. Apply the same conflict and
  // storage warnings so history restoration cannot overwrite an unsaved edit.
  const preserveEdits = (submitted: string) => {
    const current = JSON.stringify(values());
    if (current === submitted) return false;
    saveDraft(current);
    return true;
  };
  const renderWidget = () => {
    const turnstile = provider();
    if (disposed || !navigator.onLine || !turnstile) return;
    const generation = ++widgetGeneration;
    expire();
    const failed = () => {
      expire();
      retryVisible(navigator.onLine);
      setVerification("verification-failed", "Verification failed. Please verify again.");
    };
    try {
      if (widgetId) {
        turnstile.remove(widgetId);
        widgetId = "";
      }
      widgetId = turnstile.render(challenge, {
        sitekey: options.sitekey,
        ...(options.action ? { action: options.action } : {}),
        theme: "auto",
        size: compact.matches ? "compact" : "normal",
        callback: (value) => {
          if (disposed || generation !== widgetGeneration) return;
          if (!navigator.onLine) return;
          token = value;
          retryVisible(false);
          submitButton.disabled = sending || !token;
          setVerification("verification-ready", "Verification ready.");
        },
        "expired-callback": () => {
          if (disposed || generation !== widgetGeneration) return;
          expire();
          retryVisible(navigator.onLine);
          setVerification("verification-expired", "Verification expired. Please verify again.");
        },
        "error-callback": () => {
          if (disposed || generation !== widgetGeneration) return;
          failed();
        },
      });
    } catch {
      // A provider can register callbacks before a render attempt throws.
      widgetGeneration++;
      failed();
    }
  };
  const startVerification = () => {
    if (disposed || sending) return;
    expire();
    retryVisible(false);
    if (!navigator.onLine) {
      setVerification(
        "verification-offline",
        "You are offline. Keep this tab open and reconnect to verify and send.",
      );
      return;
    }
    if (provider()) {
      renderWidget();
      return;
    }
    if (loader) return;
    const attempt = document.createElement("script");
    loader = attempt;
    attempt.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    attempt.async = true;
    const failed = () => {
      if (disposed || loader !== attempt) return;
      cancelLoader();
      expire();
      retryVisible(navigator.onLine);
      setVerification(
        "verification-load-failed",
        "Verification could not load. Please retry verification.",
      );
    };
    attempt.onload = () => {
      if (disposed || loader !== attempt) return;
      if (!provider()) return failed();
      cancelLoader();
      renderWidget();
    };
    attempt.onerror = failed;
    document.head.append(attempt);
  };
  retryButton?.addEventListener("click", startVerification, listener);
  compact.addEventListener("change", renderWidget, listener);
  window.addEventListener(
    "offline",
    () => {
      widgetGeneration++;
      expire();
      cancelLoader();
      retryVisible(false);
      setVerification(
        "verification-offline",
        "You are offline. Keep this tab open and reconnect to verify and send.",
      );
    },
    listener,
  );
  window.addEventListener(
    "online",
    () => {
      widgetGeneration++;
      expire();
      setVerification(
        "verification-reconnected",
        "Reconnected. Please verify again before sending.",
      );
      startVerification();
    },
    listener,
  );
  form.addEventListener(
    "submit",
    async (event) => {
      event.preventDefault();
      if (sending || !navigator.onLine || !token || !form.reportValidity()) return;
      const identity = requestId;
      const submitted = values();
      const payload = { ...submitted, turnstileToken: token, requestId: identity };
      const controller = new AbortController();
      requestController = controller;
      // Undo and autofill can emit input events without changing the final fields.
      const draft = JSON.stringify(submitted);
      if (retry) payload.requestId = retry.draft === draft ? retry.requestId : crypto.randomUUID();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      sending = true;
      submitButton.disabled = true;
      setDelivery("sending", "Sending\u2026", "delivery-sending");
      let failureCode: ContactMessageCode = "delivery-network-error";
      try {
        const response = await fetch(options.endpoint ?? "/api/contact", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify(payload),
        });
        failureCode = response.status === 504 ? "delivery-server-timeout" : "delivery-rejected";
        const result: unknown = await response.json().catch((error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") throw error;
          if (error instanceof TypeError) failureCode = "delivery-network-error";
          return null;
        });
        const data = (result && typeof result === "object" ? result : {}) as {
          success?: unknown;
          error?: unknown;
          code?: unknown;
        };
        if (
          !response.ok ||
          data.success !== true ||
          data.error != null ||
          data.code === "form-unavailable" ||
          data.code === "service-unavailable" ||
          data.code === "delivery-unconfirmed"
        ) {
          const serverMessage =
            typeof data.error === "string" && data.error.trim() ? data.error : undefined;
          if (data.code === "form-unavailable") failureCode = "delivery-form-unavailable";
          else if (data.code === "service-unavailable") failureCode = "delivery-service-unavailable";
          else if (data.code === "delivery-unconfirmed") failureCode = "delivery-unconfirmed";
          else if (
            failureCode === "delivery-rejected" &&
            !serverMessage &&
            (response.ok || response.status >= 500) &&
            data.success !== false
          )
            failureCode = "delivery-unconfirmed";
          else if (data.code === undefined) {
            // Older endpoints used text instead of machine-readable availability codes.
            if (
              data.error === "The form is unavailable. Please use email instead." ||
              data.error === "The form is unavailable. Please try again later."
            )
              failureCode = "delivery-form-unavailable";
            if (
              data.error === "The service is unavailable. Please use email instead." ||
              data.error === "The service is unavailable. Please try again later."
            )
              failureCode = "delivery-service-unavailable";
          }
          const fallback =
            failureCode === "delivery-unconfirmed" || failureCode === "delivery-server-timeout"
              ? unconfirmed
              : "Your message could not be sent. Please retry.";
          throw new Error(serverMessage ?? fallback);
        }
        if (disposed) return;
        retry = undefined;
        if (!preserveEdits(draft)) {
          form.reset();
          requestId = crypto.randomUUID();
          try {
            if (
              lastStoredDraft?.snapshot === draft &&
              localStorage.getItem(draftKey) === lastStoredDraft.raw
            )
              localStorage.removeItem(draftKey);
            lastStoredDraft = null;
          } catch {
            warnDraft();
          }
          if (draftWarning !== undefined && lastStoredDraft === null) {
            draftWarning = undefined;
            showVerification();
          }
          setDelivery("accepted", "Message sent.", "delivery-accepted");
        } else {
          requestId = crypto.randomUUID();
          setDelivery(
            "accepted-with-edits",
            "Message sent. Your changes have not been sent.",
            "delivery-accepted-with-edits",
          );
        }
      } catch (error) {
        if (disposed) return;
        preserveEdits(draft);
        retry = { draft, requestId: payload.requestId };
        const timedOut = error instanceof DOMException && error.name === "AbortError";
        setDelivery(
          "error",
          timedOut
            ? "The request timed out. Your message may have been accepted. Please wait before retrying. Another attempt may deliver a duplicate."
            : failureCode !== "delivery-network-error" && error instanceof Error
              ? error.message
              : unconfirmed,
          timedOut ? "delivery-client-timeout" : failureCode,
        );
      } finally {
        clearTimeout(timeout);
        requestController = undefined;
        sending = false;
        if (!disposed) {
          expire();
          if (navigator.onLine) renderWidget();
        }
      }
    },
    listener,
  );
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    retry = undefined;
    events.abort();
    requestController?.abort();
    cancelLoader();
    mounts.delete(form);
    if (widgetId) provider()?.remove(widgetId);
  };
  mounts.set(form, dispose);
  startVerification();
  return dispose;
}
