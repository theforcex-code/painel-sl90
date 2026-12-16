/** Refaz sozinho uma conexão que caiu, enquanto o usuário não soltar o aparelho. */
const RETRY_MS = 5000;

/**
 * @param {{
 *   target: { readonly chosen: boolean, readonly connected: boolean },
 *   reconnect: () => Promise<void>,
 *   delayMs?: number,
 * }} options
 */
export function createKeeper({ target, reconnect, delayMs = RETRY_MS }) {
  let waiting = false;
  const isNeeded = () => target.chosen && !target.connected;

  async function attempt() {
    try {
      if (isNeeded()) await reconnect();
    } catch {
      // Aparelho desligado ou longe é o caso esperado: a tela já mostra "tentando".
    } finally {
      waiting = false;
      check();
    }
  }

  function check() {
    if (waiting || !isNeeded()) return;
    waiting = true;
    setTimeout(attempt, delayMs);
  }

  return Object.freeze({ check });
}
