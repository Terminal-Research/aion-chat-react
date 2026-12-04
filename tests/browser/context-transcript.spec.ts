import { expect, test } from "@playwright/test";

test("reopens a working task, reconciles its live answer, then restores the recorded turns", async ({ page }) => {
  await page.goto("/tests/browser/fixture/index.html?transcript");
  await page.getByRole("button", { name: "Available agent Aion agent", exact: true }).click();
  const threads = page.locator(".aion-chat__conversation-select");
  await threads.first().click();
  const log = page.getByRole("log");
  const messages = log.locator(".aion-chat__message-content");
  const original = ["Initial question", "First recorded answer", "Pending question"];
  await expect(messages).toHaveText(original);
  await page.getByText("Task details", { exact: true }).click();
  await expect(page.getByText("Partial stored stream", { exact: true })).toBeVisible();
  await expect(page.getByText("Task status text", { exact: true })).toBeVisible();
  await page.getByText("Task details", { exact: true }).click();

  await page.getByRole("textbox", { name: "Chat message" }).fill("Continue the review");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(messages).toHaveText([...original, "Continue the review", "Live partial"]);
  await page.evaluate(() => window.dispatchEvent(new Event("finish-transcript")));
  await expect(messages).toHaveText([...original, "Continue the review", "Final live delivery"]);

  await threads.nth(1).click();
  await expect(log.getByText("Continue the review")).toHaveCount(0);
  await page.getByRole("button", { name: /Initial question/ }).first().click();
  await expect(messages).toHaveText([...original, "Continue the review", "Final recorded answer"]);
  await expect(log.getByText("Final live delivery")).toHaveCount(0);
  await page.getByText("Task details", { exact: true }).click();
  await expect(page.getByText("Final live delivery", { exact: true })).toBeVisible();
});

test("prepends an older task and displays its final stream once without losing the newer task", async ({ page }) => {
  await page.goto("/tests/browser/fixture/index.html?transcript");
  await page.getByRole("button", { name: "Available agent Aion agent", exact: true }).click();
  await page.locator(".aion-chat__conversation-select").first().click();
  const messages = page.getByRole("log").locator(".aion-chat__message-content");
  await expect(messages).toHaveText(["Initial question", "First recorded answer", "Pending question"]);
  await page.getByRole("button", { name: "Load older messages" }).click();
  await expect(messages).toHaveText([
    "Archived question", "Recovered reply", "Initial question", "First recorded answer", "Pending question",
  ]);
  await expect(page.getByRole("button", { name: "Load older messages" })).toHaveCount(0);
});
