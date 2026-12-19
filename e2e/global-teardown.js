import { rm } from "node:fs/promises";

export default async function globalTeardown() {
  const runtime = process.env.PLAYWRIGHT_RUNTIME_DIR;
  if (runtime) await rm(runtime, { recursive: true, force: true });
  await rm(new URL("./storageState.json", import.meta.url), { force: true });
}
