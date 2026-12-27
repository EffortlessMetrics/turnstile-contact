import { test, expect } from "@playwright/test";
declare const process: { env: Record<string, string | undefined> };
test.skip(
  process.env.CONTACT_EXPECT_MESSAGE_API !== "true",
  "Published baseline has no semantic presentation API",
);
const messages = {
  "verification-ready": "Custom ready",
  "verification-expired": "Custom expired",
  "verification-offline": "Custom offline",
  "delivery-network-error": "Custom network",
  "delivery-server-timeout": "Custom service timeout",
  "delivery-form-unavailable": "Custom form unavailable",
  "delivery-service-unavailable": "Custom service unavailable",
  "delivery-unconfirmed": "Custom unconfirmed",
  "delivery-client-timeout": "Custom client timeout",
  "delivery-accepted": "Custom accepted",
  "delivery-accepted-with-edits": "Custom accepted with edits",
};
async function setup(page: import("@playwright/test").Page, customMessages = true) {
  await page.addInitScript((messages) => {
    (window as any).contactMessages = messages;
  }, messages);
  await page.goto(customMessages ? "/?customMessages=true" : "/");
  await page.getByLabel("Name", { exact: true }).fill("Private synthetic name");
  await page.getByLabel("Email", { exact: true }).fill("private@example.test");
  await page.getByLabel("Subject", { exact: true }).fill("Synthetic subject");
  await page.getByLabel("Message", { exact: true }).fill("Private synthetic body");
}
test("semantic verification messages preserve disabled/ready lifecycle", async ({ page }) => {
  await setup(page);
  await expect(page.locator("#verification")).toHaveText("Custom ready");
  await page.evaluate(() => (window as any).widgetOptions["expired-callback"]());
  await expect(page.locator("#verification")).toHaveText("Custom expired");
  await expect(page.locator("#submit")).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.locator("#verification")).toHaveText("Custom offline");
  await expect(page.locator("#submit")).toBeDisabled();
});
for (const scenario of [
  { name: "network", code: "delivery-network-error", expected: "Custom network" },
  {
    name: "unconfirmed",
    code: "delivery-unconfirmed",
    status: 502,
    serverCode: "delivery-unconfirmed",
    expected: "Custom unconfirmed",
  },
  {
    name: "server-timeout",
    code: "delivery-server-timeout",
    status: 504,
    expected: "Custom service timeout",
  },
  {
    name: "form-unavailable",
    code: "delivery-form-unavailable",
    status: 503,
    serverCode: "form-unavailable",
    expected: "Custom form unavailable",
  },
  {
    name: "service-unavailable",
    code: "delivery-service-unavailable",
    status: 502,
    serverCode: "service-unavailable",
    expected: "Custom service unavailable",
  },
  {
    name: "legacy-form-unavailable",
    code: "delivery-form-unavailable",
    status: 503,
    error: "The form is unavailable. Please use email instead.",
    expected: "Custom form unavailable",
  },
  {
    name: "legacy-service-unavailable",
    code: "delivery-service-unavailable",
    status: 502,
    error: "The service is unavailable. Please use email instead.",
    expected: "Custom service unavailable",
  },
  {
    name: "published-form-unavailable",
    code: "delivery-form-unavailable",
    status: 503,
    error: "The form is unavailable. Please try again later.",
    expected: "Custom form unavailable",
  },
  {
    name: "published-service-unavailable",
    code: "delivery-service-unavailable",
    status: 502,
    error: "The service is unavailable. Please try again later.",
    expected: "Custom service unavailable",
  },
  {
    name: "explicit-code-wins",
    code: "delivery-service-unavailable",
    status: 503,
    serverCode: "service-unavailable",
    error: "The form is unavailable. Please use email instead.",
    expected: "Custom service unavailable",
  },
  {
    name: "rejected",
    code: "delivery-rejected",
    status: 422,
    expected: "Arbitrary localized server message",
  },
])
  test(`stable ${scenario.name} code does not match English strings`, async ({ page }) => {
    await setup(page);
    if (scenario.name === "network")
      await page.evaluate(() => {
        window.fetch = async () => {
          throw new TypeError("Unrelated localized network message");
        };
      });
    else
      await page.route("**/api/contact", (r) =>
        r.fulfill({
          status: scenario.status!,
          json: {
            error: scenario.error ?? "Arbitrary localized server message",
            ...(scenario.serverCode ? { code: scenario.serverCode } : {}),
          },
        }),
      );
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await expect(page.locator("#delivery")).toHaveText(scenario.expected);
    await expect(page.locator("#accepted")).toBeHidden();
    const events = await page.evaluate(() => (window as any).deliveryEvents);
    expect(events.at(-1)).toEqual({ state: "error", code: scenario.code });
    expect(
      events.every((event: any) =>
        Object.keys(event).every((key) => key === "state" || key === "code"),
      ),
    ).toBe(true);
  });
test("client timeout message preserves request identity and draft", async ({ page }) => {
  await page.clock.install();
  await setup(page);
  await page.evaluate(() => {
    window.fetch = async (_input, init) =>
      new Promise((_resolve, reject) =>
        init!.signal!.addEventListener("abort", () =>
          reject(new DOMException("Localized timeout", "AbortError")),
        ),
      );
  });
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.clock.fastForward(30001);
  await expect(page.locator("#delivery")).toHaveText("Custom client timeout");
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Private synthetic body");
  expect((await page.evaluate(() => (window as any).deliveryEvents)).at(-1)).toEqual({
    state: "error",
    code: "delivery-client-timeout",
  });
});

for (const outcome of ["missing receipt", "lost response", "empty response", "conflicting response"]) {
  test(`${outcome} warns about duplicates and keeps the draft until a deliberate retry`, async ({ page }) => {
    const posts: { requestId: string; turnstileToken: string }[] = [];
    await page.route("**/api/contact", (route) => {
      posts.push(route.request().postDataJSON());
      if (posts.length > 1) return route.fulfill({ json: { success: true } });
      if (outcome === "lost response") return route.abort();
      if (outcome === "empty response") return route.fulfill({ status: 204 });
      if (outcome === "conflicting response")
        return route.fulfill({ json: { success: true, code: "delivery-unconfirmed" } });
      return route.fulfill({
        status: 502,
        json: {
          code: "delivery-unconfirmed",
          error: "Wait before retrying. Another attempt may deliver a duplicate.",
        },
      });
    });
    await setup(page, false);
    const submit = page.getByRole("button", { name: "Send message", exact: true });
    await submit.press("Enter");
    const status = page.locator("#delivery");
    await expect(status).toContainText("may deliver a duplicate");
    await expect(status).toBeVisible();
    await expect(status).toHaveAttribute("role", "status");
    await expect(status).toHaveAttribute("aria-atomic", "true");
    await expect(page.locator("#accepted")).toBeHidden();
    await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Private synthetic body");
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("contact-form-draft")!).message))
      .toBe("Private synthetic body");
    expect(posts).toHaveLength(1);
    if (outcome === "lost response") {
      const field = page.getByLabel("Message", { exact: true });
      await field.press("End");
      await field.press("x");
      await field.press("Backspace");
      await expect(field).toHaveValue("Private synthetic body");
    }
    await submit.click();
    await expect(page.locator("#accepted")).toBeVisible();
    expect(posts).toHaveLength(2);
    expect(posts[1].requestId).toBe(posts[0].requestId);
    expect(posts[1].turnstileToken).not.toBe(posts[0].turnstileToken);
  });
}

test("a changed message gets a new identity after an interrupted send", async ({ page }) => {
  const ids: string[] = [];
  await page.route("**/api/contact", (route) => {
    ids.push(route.request().postDataJSON().requestId);
    return route.abort();
  });
  await setup(page);
  const submit = page.getByRole("button", { name: "Send message", exact: true });
  await submit.click();
  await expect(page.locator("#delivery")).toHaveText("Custom network");
  await page.getByLabel("Message", { exact: true }).fill("A different enquiry");
  await submit.click();
  await expect(page.locator("#delivery")).toHaveText("Custom network");
  expect(ids).toHaveLength(2);
  expect(ids[1]).not.toBe(ids[0]);
});

for (const success of [true, false]) {
  test(`${success ? "acceptance" : "failure"} preserves edits without an input event`, async ({ page }) => {
    await setup(page, false);
    const field = page.getByLabel("Message", { exact: true });
    await page.route("**/api/contact", async (route) => {
      await field.evaluate((element: HTMLTextAreaElement) => {
        element.setRangeText("Unsent edit", 0, element.value.length);
      });
      await route.fulfill({ json: { success } });
    });
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await expect(page.locator("#delivery")).toHaveAttribute(
      "data-contact-state", success ? "accepted-with-edits" : "error",
    );
    await expect(page.locator("#accepted")).toBeHidden();
    await expect(field).toHaveValue("Unsent edit");
    await page.reload();
    await expect(field).toHaveValue("Unsent edit");
  });

  for (const scenario of ["typing", "full storage", "another tab"] as const) {
    test(`${success ? "acceptance" : "failure"} keeps pending editor changes after ${scenario}`, async ({ page }) => {
      await setup(page, false);
      const field = page.getByLabel("Message", { exact: true });
      await page.route("**/api/contact", async (route) => {
        if (scenario === "typing") await field.fill("Intermediate edit");
        await field.evaluate((element: HTMLTextAreaElement, scenario) => {
          if (scenario === "full storage") {
            Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
          } else if (scenario === "another tab") {
            const key = "contact-form-draft";
            const other = JSON.parse(localStorage.getItem(key)!);
            localStorage.setItem(key, JSON.stringify({ ...other, message: "Other draft" }));
          }
          element.setRangeText("Latest edit", 0, element.value.length);
        }, scenario);
        await route.fulfill({ json: { success } });
      });
      await page.locator("#submit").click();
      await expect(page.locator("#delivery")).toHaveAttribute(
        "data-contact-state", success ? "accepted-with-edits" : "error",
      );
      await expect(page.locator("#accepted")).toBeHidden();
      const verification = page.locator("#verification");
      if (scenario === "typing") await expect(verification).toHaveText("Verification ready.");
      else await expect(verification).toContainText(
        scenario === "full storage" ? "Draft storage is unavailable" : "changed elsewhere",
      );
      await page.evaluate(async () => {
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await expect(field).toHaveValue("Latest edit");
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("contact-form-draft")!).message);
      expect(saved).toBe(
        scenario === "typing" ? "Latest edit" : scenario === "another tab" ? "Other draft" : "Private synthetic body",
      );
    });
  }
}

test("accepted event contains only semantic status and preserves green indicator", async ({
  page,
}) => {
  await page.route("**/api/contact", (r) => r.fulfill({ json: { success: true } }));
  await setup(page);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator("#delivery")).toHaveText("Custom accepted");
  await expect(page.locator("#accepted")).toBeVisible();
  expect((await page.evaluate(() => (window as any).deliveryEvents)).at(-1)).toEqual({
    state: "accepted",
    code: "delivery-accepted",
  });
});

test("pending edits use their own customizable acceptance message", async ({ page }) => {
  let release: (() => void) | undefined;
  await page.route("**/api/contact", async (route) => {
    await new Promise<void>((resolve) => { release = resolve; });
    await route.fulfill({ json: { success: true } });
  });
  await setup(page);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect.poll(() => !!release).toBe(true);
  await page.getByLabel("Message", { exact: true }).fill("Unsent edits");
  release!();
  await expect(page.locator("#delivery")).toHaveText("Custom accepted with edits");
  await expect(page.locator("#accepted")).toBeHidden();
  expect((await page.evaluate(() => (window as any).deliveryEvents)).at(-1)).toEqual({
    state: "accepted-with-edits", code: "delivery-accepted-with-edits",
  });
});

test("response-body transport failure retains network semantics after headers", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    window.fetch = async () =>
      ({
        ok: true,
        status: 200,
        json: async () => {
          throw new TypeError("Localized interrupted body");
        },
      }) as unknown as Response;
  });
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator("#delivery")).toHaveText("Custom network");
  await expect(page.locator("#accepted")).toBeHidden();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Private synthetic body");
  expect((await page.evaluate(() => (window as any).deliveryEvents)).at(-1)).toEqual({
    state: "error",
    code: "delivery-network-error",
  });
});
test("delivery event reaches external shadow host listener with no form data", async ({ page }) => {
  await page.route("**/api/contact", (r) => r.fulfill({ json: { success: true } }));
  await setup(page);
  await page.evaluate(() => {
    const host = document.createElement("div");
    document.body.append(host);
    host.attachShadow({ mode: "open" }).append(document.querySelector("#contact")!);
    (window as any).hostEvents = [];
    document.addEventListener("contact:delivery-state", (event) =>
      (window as any).hostEvents.push((event as CustomEvent).detail),
    );
  });
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator("#accepted")).toBeVisible();
  const events = await page.evaluate(() => (window as any).hostEvents);
  expect(events.at(-1)).toEqual({ state: "accepted", code: "delivery-accepted" });
  expect(
    events.every((event: any) =>
      Object.keys(event).every((key) => key === "state" || key === "code"),
    ),
  ).toBe(true);
});

test("a throwing widget render can be retried and its stale callback is ignored", async ({ page }) => {
  let sends = 0;
  await page.route("**/api/contact", (route) => { sends++; return route.abort(); });
  await page.route("https://challenges.cloudflare.com/**", (route) => route.fulfill({
    contentType: "text/javascript",
    body: `window.turnstile = {
      render(element, options) {
        if (!window.failedWidget) {
          window.failedWidget = options;
          throw new Error("Cannot render");
        }
        options.callback("mock-fresh-token");
        return "widget";
      },
      remove() {}
    };`,
  }));
  await page.goto("/?provider=remote");
  const retry = page.getByRole("button", { name: "Retry verification" });
  await expect(retry).toBeVisible();
  await page.evaluate(() => (window as any).failedWidget.callback("stale-token"));
  await expect(page.locator("#submit")).toBeDisabled();
  await retry.click();
  await expect(page.locator("#submit")).toBeEnabled();
  await expect(retry).toBeHidden();
  expect(sends).toBe(0);
});

test("a stale disposer leaves a later mount active", async ({ page }) => {
  await page.goto("/");
  const sameMount = await page.evaluate(() => {
    const form = window as any;
    form.dispose();
    const current = form.mountAgain();
    form.dispose();
    return current === form.mountAgain();
  });
  expect(sameMount).toBe(true);
});
