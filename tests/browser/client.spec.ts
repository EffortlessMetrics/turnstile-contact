import { test, expect, type Page } from "@playwright/test";
declare const process: { env: Record<string, string | undefined> };
async function fields(page: Page, subject = "Synthetic subject") {
  await page.getByLabel("Name", { exact: true }).fill("Synthetic sender");
  await page.getByLabel("Email", { exact: true }).fill("sender@example.test");
  await page.getByLabel("Subject", { exact: true }).fill(subject);
  await page.getByLabel("Message", { exact: true }).fill("Synthetic message, never delivered.");
}
test("verification-only never reports delivery acceptance or submits", async ({ page }) => {
  let sends = 0;
  await page.route("**/api/contact", (r) => {
    sends++;
    return r.abort();
  });
  await page.goto("/");
  await expect(page.locator("#verification")).toHaveText("Verification ready.");
  await expect(page.locator("#accepted")).toBeHidden();
  await expect(page.locator("#delivery")).toHaveText("");
  expect(sends).toBe(0);
});
test("accepted and repeated sends announce accessibly, show one check and use new identities", async ({
  page,
}) => {
  const payloads: any[] = [];
  await page.route("**/api/contact", (r) => {
    payloads.push(r.request().postDataJSON());
    return r.fulfill({ json: { success: true, message: "Unapproved extra thank-you copy" } });
  });
  await page.goto("/");
  await fields(page);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator("#accepted")).toBeVisible();
  await expect(page.locator("#delivery")).toHaveText("Message sent.");
  await expect(page.locator("#delivery")).toHaveAttribute("role", "status");
  await expect(page.locator("#delivery")).toHaveAttribute("aria-live", "polite");
  await expect(page.locator("#delivery")).toHaveAttribute("aria-atomic", "true");
  await expect(page.locator("#accepted")).toHaveAttribute("aria-hidden", "true");
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("");
  expect(await page.evaluate(() => localStorage.getItem("contact-form-draft"))).toBeNull();
  await fields(page, "Second subject");
  await expect(page.locator("#accepted")).toBeHidden();
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator("#accepted")).toBeVisible();
  expect(payloads).toHaveLength(2);
  expect(payloads[0].requestId).not.toBe(payloads[1].requestId);
});
for (const response of [
  { status: 200, json: { success: false, error: "Rejected payload" } },
  { status: 503, json: { success: true } },
  { status: 200, json: { success: "true" } },
  { status: 200, json: { success: false, error: "" } },
])
  test(`requires HTTP and boolean acceptance ${JSON.stringify(response)}`, async ({ page }) => {
    await page.route("**/api/contact", (r) => r.fulfill(response));
    await page.goto("/");
    await fields(page);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await expect(page.locator("#delivery")).toHaveAttribute("data-contact-state", "error");
    await expect(page.locator("#delivery")).toBeVisible();
    await expect(page.locator("#accepted")).toBeHidden();
    await expect(page.getByLabel("Subject", { exact: true })).toHaveValue("Synthetic subject");
  });
test("failure after success removes accepted state and retry preserves fields and identity with fresh token", async ({
  page,
}) => {
  const payloads: any[] = [];
  await page.route("**/api/contact", (r) => {
    payloads.push(r.request().postDataJSON());
    return r.fulfill(
      payloads.length === 2
        ? { status: 503, json: { error: "Visible retry error" } }
        : { json: { success: true } },
    );
  });
  await page.goto("/");
  await fields(page);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator("#accepted")).toBeVisible();
  await fields(page, "Next message");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator("#delivery")).toHaveText("Visible retry error");
  await expect(page.locator("#accepted")).toBeHidden();
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator("#accepted")).toBeVisible();
  expect(payloads[1].requestId).toBe(payloads[2].requestId);
  expect(payloads[1].turnstileToken).not.toBe(payloads[2].turnstileToken);
});
test("mounting twice does not send twice; editing a pending request preserves the new draft", async ({
  page,
}) => {
  let send: any;
  let count = 0;
  const payloads: any[] = [];
  await page.route("**/api/contact", (r) => {
    count++;
    payloads.push(r.request().postDataJSON());
    send = r;
  });
  await page.goto("/");
  await fields(page);
  await page.evaluate(() => (window as any).mountAgain());
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect.poll(() => count).toBe(1);
  await page.getByLabel("Message", { exact: true }).fill("New draft while awaiting acceptance.");
  await send.fulfill({ json: { success: true } });
  if (process.env.CONTACT_EXPECT_MESSAGE_API !== "true") {
    await expect(page.locator("#delivery")).toHaveText("Message sent.");
    await expect(page.getByLabel("Message", { exact: true })).toHaveValue("New draft while awaiting acceptance.");
    await expect(page.locator("#accepted")).toBeHidden();
    return;
  }
  await expect(page.locator("#delivery")).toHaveText("Message sent. Your changes have not been sent.");
  await expect(page.locator("#delivery")).toHaveAttribute("data-contact-state", "accepted-with-edits");
  await expect(page.locator("#delivery")).toBeInViewport();
  expect(await page.locator("#delivery").evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(1);
  expect(await page.evaluate(() => (window as any).deliveryEvents.at(-1))).toEqual({ state: "accepted-with-edits", code: "delivery-accepted-with-edits" });
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue(
    "New draft while awaiting acceptance.",
  );
  await expect(page.locator("#accepted")).toBeHidden();
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("contact-form-draft")!).message),
  ).toBe("New draft while awaiting acceptance.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect.poll(() => count).toBe(2);
  expect(payloads[1].requestId).not.toBe(payloads[0].requestId);
  expect(payloads[1].message).toBe("New draft while awaiting acceptance.");
  await send.fulfill({ json: { success: true } });
  await expect(page.locator("#delivery")).toHaveText("Message sent.");
  await expect(page.locator("#accepted")).toBeVisible();
  await page.getByLabel("Message", { exact: true }).fill("Further edited draft.");
  await expect(page.locator("#delivery")).toHaveText("");
  await expect(page.locator("#accepted")).toBeHidden();
});

test("an acceptance listener can create a new draft without it being erased", async ({ page }) => {
  test.skip(process.env.CONTACT_EXPECT_MESSAGE_API !== "true", "Published baseline predates this fix");
  await page.route("**/api/contact", (route) => route.fulfill({ json: { success: true } }));
  await page.goto("/");
  await fields(page);
  await page.evaluate(() => {
    document.querySelector("#delivery")!.addEventListener("contact:delivery-state", (event) => {
      if ((event as CustomEvent).detail.state !== "accepted") return;
      const field = document.querySelector<HTMLTextAreaElement>('textarea[name="message"]')!;
      field.value = "Draft created by listener";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  });
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Draft created by listener");
  await expect(page.locator("#delivery")).toHaveText("");
  await expect(page.locator("#accepted")).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("contact-form-draft")!).message)).toBe("Draft created by listener");
});

test("acceptance preserves a newer draft saved by another tab", async ({ page, context }) => {
  test.skip(process.env.CONTACT_EXPECT_MESSAGE_API !== "true", "Published baseline predates this fix");
  const pending = page.waitForEvent("request", (request) => request.url().endsWith("/api/contact"));
  let accept!: () => void;
  const release = new Promise<void>((resolve) => { accept = resolve; });
  await page.route("**/api/contact", async (route) => {
    await release;
    await route.fulfill({ json: { success: true } });
  });
  await page.goto("/");
  await fields(page);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await pending;

  const otherTab = await context.newPage();
  await otherTab.goto("/");
  const message = otherTab.getByLabel("Message", { exact: true });
  await expect(message).toHaveValue("Synthetic message, never delivered.");
  await message.fill("Unsent draft from the other tab");
  accept();
  await expect(page.locator("#accepted")).toBeVisible();
  await otherTab.reload();
  await expect(message).toHaveValue("Unsent draft from the other tab");
});
