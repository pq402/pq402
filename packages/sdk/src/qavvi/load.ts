/**
 * Loads one of `@qavvi/capsules`' modules on first use, because the package is optional. Only its own
 * absence gets the advice to install it: any other failure is passed on as it is.
 */
export async function loadQavvi<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    if ((code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") && message?.includes("@qavvi/capsules")) {
      throw new Error(
        "The Qavvi review needs @qavvi/capsules, which isn't installed. Run: npm install @qavvi/capsules (it needs Node.js 22.13 or later)",
        { cause: error },
      );
    }
    throw error;
  }
}

/** Loads everything the Edgenet guard uses, so that a program can refuse to start without it. Throws if something is missing. */
export async function requireQavvi(): Promise<void> {
  await loadQavvi(() => Promise.all([import("@qavvi/capsules"), import("@qavvi/capsules/tdx/verify"), import("@qavvi/capsules/http")]));
}
