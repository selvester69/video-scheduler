import { test, expect } from "@playwright/test";

test.describe("Responsive workspace navigation", () => {
  test("desktop navigation has seven named workspace links", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await expect(page.locator(".tabs a[data-workspace]")).toHaveCount(7);
    await expect(page.locator('.tabs a[data-workspace="Schedule"]')).toBeVisible();
  });

  test("mobile navigation opens as a labeled drawer and closes after navigation", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto("/");
    const toggle = page.locator("#mobileNavToggle");
    const sidebar = page.locator("#appSidebar");
    await expect(toggle).toBeVisible();
    await expect(sidebar).toBeHidden();

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(sidebar).toBeVisible();
    await expect(sidebar.locator(".tabs a[data-workspace]")).toHaveCount(7);
    await sidebar.getByRole("link", { name: "Library" }).click();
    await expect(page).toHaveURL(/#media$/);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  test("Escape closes the drawer and restores focus to its toggle", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto("/");
    const toggle = page.locator("#mobileNavToggle");
    await toggle.click();
    await page.keyboard.press("Escape");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toBeFocused();
  });
});
