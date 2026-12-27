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

test.describe("local draft recovery", () => {
  test.skip(process.env.CONTACT_EXPECT_MESSAGE_API !== "true", "Published baseline predates this fix");

  for (const change of ["edit", "clear", "accept"]) {
    test(`history cannot resurrect a draft after ${change}`, async ({ page }) => {
      await page.route("**/api/contact", (route) => route.fulfill({ json: { success: true } }));
      await page.goto("/");
      await fields(page);
      await page.goto("/?visit=second");
      const message = page.getByLabel("Message", { exact: true });
      await expect(message).toHaveValue("Synthetic message, never delivered.");
      if (change === "accept") {
        await page.locator("#submit").click();
        await expect(page.locator("#accepted")).toBeVisible();
      } else if (change === "clear") {
        for (const label of ["Name", "Email", "Subject", "Message"])
          await page.getByLabel(label, { exact: true }).fill("");
      } else {
        await message.fill("Newer message");
      }
      const expected = change === "edit" ? "Newer message" : "";
      await page.goBack();
      await expect(message).toHaveValue(expected);
      await page.getByLabel("Subject", { exact: true }).fill("Only the subject changed");
      await page.reload();
      await expect(message).toHaveValue(expected);
      await expect(page.getByLabel("Subject", { exact: true })).toHaveValue("Only the subject changed");
      if (change !== "edit") await expect(page.getByLabel("Email", { exact: true })).toHaveValue("");
    });
  }

  for (const malformed of [[], { name: "Partial update", message: 42 }]) {
    test(`history ignores malformed drafts atomically: ${JSON.stringify(malformed)}`, async ({ page }) => {
      await page.goto("/");
      await fields(page);
      await page.evaluate((draft) => {
        localStorage.setItem("contact-form-draft", JSON.stringify(draft));
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      }, malformed);
      await expect(page.locator("#verification")).toContainText("Draft storage is unavailable");
      await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Synthetic sender");
      await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Synthetic message, never delivered.");
    });
  }

  for (const rewritten of [false, true]) {
    test(`acceptance ${rewritten ? "preserves a later rewrite of" : "clears"} a formatted draft`, async ({ page }) => {
      const key = "contact-form-draft";
      const saved = {
        message: "Draft from an earlier form", subject: "Synthetic subject",
        email: "sender@example.test", name: "Synthetic sender",
      };
      await page.goto("/");
      await page.evaluate(({ key, saved }) => localStorage.setItem(key, JSON.stringify(saved, null, 2)), { key, saved });
      await page.reload();
      const message = page.getByLabel("Message", { exact: true });
      await expect(message).toHaveValue(saved.message);
      await page.route("**/api/contact", async (route) => {
        if (rewritten) {
          await page.evaluate(({ key, saved }) => localStorage.setItem(key, JSON.stringify(saved)), { key, saved });
        }
        await route.fulfill({ json: { success: true } });
      });
      await page.locator("#submit").click();
      await expect(page.locator("#accepted")).toBeVisible();
      expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
        rewritten ? JSON.stringify(saved) : null,
      );
      await page.reload();
      await expect(message).toHaveValue(rewritten ? saved.message : "");
    });
  }

  test("editing an older tab leaves the other draft intact and warns before leaving", async ({
    page, context,
  }) => {
    await page.route("**/api/contact", (route) => route.fulfill({ json: { success: true } }));
    await page.goto("/");
    await fields(page);
    const other = await context.newPage();
    await other.goto("/");
    await other.getByLabel("Message", { exact: true }).fill("Newer draft");
    await page.getByLabel("Subject", { exact: true }).fill("Older tab only");
    await expect(page.locator("#verification")).toContainText("changed elsewhere");
    await expect(page.getByLabel("Subject", { exact: true })).toHaveValue("Older tab only");
    await page.locator("#submit").click();
    await expect(page.locator("#accepted")).toBeVisible();
    await other.reload();
    await expect(other.getByLabel("Message", { exact: true })).toHaveValue("Newer draft");
    await expect(other.getByLabel("Subject", { exact: true })).toHaveValue("Synthetic subject");
  });

  test("a failed save cannot erase a different saved draft on acceptance", async ({ page }) => {
    await page.route("**/api/contact", (route) => route.fulfill({ json: { success: true } }));
    await page.goto("/");
    await fields(page);
    await page.evaluate(() => {
      Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
    });
    await page.getByLabel("Message", { exact: true }).fill("Unsaved revision");
    await expect(page.locator("#verification")).toContainText("Draft storage is unavailable");
    await page.locator("#submit").click();
    await expect(page.locator("#accepted")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Synthetic message, never delivered.");
  });

  test("blocked storage keeps editing usable and opt-out never touches storage", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() {
          document.documentElement?.setAttribute("data-storage-read", "true");
          throw new DOMException("Blocked", "SecurityError");
        },
      });
    });
    await page.goto("/");
    await fields(page);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(page.locator("#verification")).toContainText("Keep this tab open");
    await expect(page.locator("#verification")).toContainText("Draft storage is unavailable");
    await page.goto("/?persist=false");
    await fields(page);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(page.locator("#verification")).toContainText("Keep this tab open");
    await expect(page.locator("html")).not.toHaveAttribute("data-storage-read", "true");
  });
});
