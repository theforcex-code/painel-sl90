/** Segura a tela acesa enquanto for preciso; um pedido de cada vez. */

/**
 * @param {{ wakeLock: WakeLock | undefined, isNeeded: () => boolean }} options
 * @returns {{ update: () => Promise<void> }}
 */
export function createAwake({ wakeLock, isNeeded }) {
  let lock = null;
  let queue = Promise.resolve();

  async function apply() {
    const isHeld = lock !== null && !lock.released;
    if (isNeeded() === isHeld) return;
    try {
      if (isHeld) await lock.release();
      else lock = (await wakeLock?.request("screen")) ?? null;
    } catch {
      lock = null; // bateria fraca: o sistema nega, e o painel segue funcionando
    }
  }

  return Object.freeze({
    update() {
      queue = queue.then(apply);
      return queue;
    },
  });
}
