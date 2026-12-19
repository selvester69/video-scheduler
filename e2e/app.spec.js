import { test, expect } from "@playwright/test";

test.describe("App shell and seven-workspace navigation", () => {
  test("sidebar presents the seven top-level workspaces", async ({ page }) => {
    await page.goto("/");
    const workspaces = ["Home", "Upload", "Schedule", "Automations", "Library", "Connections", "Settings & Ops"];
    await expect(page.locator(".tabs a[data-workspace]")).toHaveCount(workspaces.length);
    for (const label of workspaces) {
      await expect(page.locator(`.tabs a[data-workspace="${label}"]`)).toHaveCount(1);
    }
  });

  test("workspace subnavigation keeps the existing sections directly reachable", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Settings & Ops" }).click();
    await expect(page).toHaveURL(/#settings$/);
    await page.getByRole("link", { name: "Database explorer" }).click();
    await expect(page).toHaveURL(/#explorer$/);
    await expect(page.locator("section#explorer")).toHaveClass(/active/);
    await expect(page.locator(".tabs a[data-workspace='Settings & Ops']")).toHaveClass(/active/);
    await expect(page.locator("#workspaceSubnav a[aria-current='page']")).toHaveText("Database explorer");
  });

  test("header upload action opens the unified Upload workspace", async ({ page }) => {
    await page.goto("/");
    await page.locator("#newUpload").click();
    await expect(page).toHaveURL(/#upload$/);
    await expect(page.locator("section#upload")).toHaveClass(/active/);
  });
});
