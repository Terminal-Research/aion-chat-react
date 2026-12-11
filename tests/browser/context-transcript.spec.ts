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
  await expect(page.getByText("Task details", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Partial stored stream", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Task status text", { exact: true })).toHaveCount(0);

  await page.getByRole("textbox", { name: "Chat message" }).fill("Continue the review");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(messages).toHaveText([...original, "Continue the review", "Live partial"]);
  await page.evaluate(() => window.dispatchEvent(new Event("finish-transcript")));
  await expect(messages).toHaveText([...original, "Continue the review", "Final live delivery"]);
  const file = log.getByRole("link", { name: "report.csv" });
  await expect(file).toHaveAttribute("href", "https://example.org/report.csv");

  await threads.nth(1).click();
  await expect(log.getByText("Continue the review")).toHaveCount(0);
  await expect(file).toHaveCount(0);
  await page.getByRole("button", { name: /Initial question/ }).first().click();
  await expect(messages).toHaveText([...original, "Continue the review", "Final recorded answer"]);
  await expect(file).toHaveAttribute("href", "https://example.org/report.csv");
  await expect(page.getByText("Final live delivery", { exact: true })).toHaveCount(0);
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
  await expect(page.getByText("Recovered reply", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("log").getByRole("link", { name: "report.csv" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Load older messages" })).toHaveCount(0);
});
