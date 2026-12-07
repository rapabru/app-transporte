import { describe, expect, it, vi } from "vitest";
import { removeServiceWorkers } from "./devCleanup";

function setup({ controlled = false, registrations = 1, unregisters = true } = {}) {
  const regs = Array.from({ length: registrations }, () => ({ unregister: vi.fn(async () => unregisters) }));
  const workers = {
    controller: controlled ? ({} as ServiceWorker) : null,
    getRegistrations: async () => regs as unknown as ServiceWorkerRegistration[],
  };
  const names = new Set(["static-v2", "data-v2", "static-v1", "other-app", "data-cache"]);
  const caches = {
    keys: async () => [...names],
    delete: vi.fn(async (name: string) => names.delete(name)),
  };
  return { regs, workers, caches, names };
}

describe("removeServiceWorkers (dev cleanup)", () => {
  it("unregisters every worker and drops only the service worker's caches", async () => {
    const { regs, workers, caches, names } = setup({ registrations: 2 });
    await removeServiceWorkers(workers, caches);
    for (const reg of regs) expect(reg.unregister).toHaveBeenCalledOnce();
    expect([...names]).toEqual(["other-app", "data-cache"]);
  });

  it("asks for a reload only when a worker still controls the page", async () => {
    expect(await removeServiceWorkers(setup({ controlled: true }).workers)).toBe(true);
    expect(await removeServiceWorkers(setup({ controlled: false }).workers)).toBe(false);
  });

  it("does not ask for a reload when nothing could be unregistered", async () => {
    expect(await removeServiceWorkers(setup({ controlled: true, unregisters: false }).workers)).toBe(false);
    expect(await removeServiceWorkers(setup({ controlled: true, registrations: 0 }).workers)).toBe(false);
  });

  it("works without the Cache API", async () => {
    const { workers, regs } = setup();
    await expect(removeServiceWorkers(workers)).resolves.toBe(false);
    expect(regs[0].unregister).toHaveBeenCalledOnce();
  });
});
