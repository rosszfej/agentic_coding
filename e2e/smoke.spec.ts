import { expect, test } from "@playwright/test";

test("navigation and settings persist across a reload", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();

  await page.getByRole("link", { name: "Settings" }).click();
  const rounds = page.getByLabel("Max fix rounds");
  await rounds.fill("7");
  await page.getByRole("button", { name: "Save defaults" }).click();
  await expect(page.getByText("Saved")).toBeVisible();

  await page.reload();
  await expect(page.getByLabel("Max fix rounds")).toHaveValue("7");
});

test("skills: edit in Monaco, save as a new version, restore the old one", async ({ page }) => {
  await page.goto("/skills");
  await page.getByRole("button", { name: /^tester/i }).click();
  await expect(page.getByRole("region", { name: /tester · v1/i })).toBeVisible();

  // The real, locally bundled Monaco editor (no CDN): type into it.
  const editor = page.locator(".monaco-editor").first();
  await expect(editor).toBeVisible({ timeout: 20_000 });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("\nAlways attach screenshots.\n");
  await expect(page.getByText("UNSAVED")).toBeVisible();
  await page.getByRole("button", { name: "Save as v2" }).click();
  await expect(page.getByRole("region", { name: /tester · v2/i })).toBeVisible();

  await page.getByRole("tab", { name: /History/ }).click();
  await page.getByRole("button", { name: "Restore v1" }).click();
  await expect(page.getByRole("region", { name: /tester · v3/i })).toBeVisible();
});

test("agents page shows every agent and never offers WebFetch", async ({ page }) => {
  await page.goto("/agents");
  for (const name of ["Orchestrator", "Specifier", "Test writer", "Coder", "Tester"]) {
    await expect(page.getByRole("region", { name })).toBeVisible();
  }
  await expect(page.getByRole("checkbox", { name: "WebFetch" })).toHaveCount(0);
});

test("the API refuses cross-origin and non-JSON requests (SPEC §12.1)", async ({ request }) => {
  const foreign = await request.get("/api/settings", { headers: { origin: "http://127.0.0.1:32775" } });
  expect(foreign.status()).toBe(403);
  const form = await request.post("/api/projects/x/stop", { headers: { "content-type": "application/x-www-form-urlencoded" }, data: "a=1" });
  expect(form.status()).toBe(415);
  const ok = await request.get("/api/settings");
  expect(ok.status()).toBe(200);
});
