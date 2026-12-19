import { test, expect } from "@playwright/test";

test("Rotation shows upcoming read-only slot previews for each rule", async ({ page }) => {
  await page.route("**/api/folders", (route) => route.fulfill({
    json: [{ id: "folder-1", path: "/videos", status: "reachable", itemCount: 1, scanInterval: 300 }],
  }));
  await page.route("**/api/folders/folder-1/items", (route) => route.fulfill({
    json: [{ filename: "sample.mp4", sizeBytes: 32, sha256: "1234567890abcdef", status: "eligible" }],
  }));
  await page.route("**/api/folders/folder-1/rules", (route) => route.fulfill({
    json: [{ id: "rule-1", channel_id: "channel-1", frequency: "daily", timeOfDay: "09:00", timezone: "UTC", pool_mode: "shared", active: true }],
  }));
  await page.route("**/api/rules/rule-1/slots?*", (route) => route.fulfill({
    json: {
      ruleId: "rule-1",
      horizonHours: 72,
      slots: [
        { slot: Math.floor(Date.now() / 1000) + 3600, assigned: false, status: "open", jobId: null },
        { slot: Math.floor(Date.now() / 1000) + 7200, assigned: true, status: "pending", jobId: "job-1" },
      ],
    },
  }));

  await page.goto("/#rotation");
  await expect(page.locator("#rotation")).toHaveClass(/active/);
  const slots = page.locator(".rotation-slot-preview li");
  await expect(slots).toHaveCount(2);
  await expect(slots.nth(0)).toContainText("Open");
  await expect(slots.nth(1)).toContainText("Assigned");
  await expect(slots.nth(1).getByRole("button", { name: "Edit upload" })).toBeVisible();
});
