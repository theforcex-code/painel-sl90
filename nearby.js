/** Aparelhos que o navegador já liberou para o painel em outra abertura. */
const NEARBY_TIMEOUT_MS = 8000;
const seen = new WeakSet(); // aparelhos que o rádio já viu nesta abertura

/** O usuário acabou de escolher na lista: está por perto. */
export const markNearby = (device) => seen.add(device);

/**
 * Nem todo navegador lembra aparelhos; nesse caso a resposta é "nenhum".
 * @param {Bluetooth | undefined} bluetooth
 * @param {(name: string) => boolean} matches
 * @returns {Promise<BluetoothDevice | null>}
 */
export async function findKnown(bluetooth, matches) {
  if (typeof bluetooth?.getDevices !== "function") return null;
  const devices = await bluetooth.getDevices();
  return devices.find((device) => matches(device.name ?? "")) ?? null;
}

/** O Chrome só conecta num aparelho lembrado depois de ouvir um anúncio dele. */
async function waitNearby(device) {
  if (typeof device.watchAdvertisements !== "function") return;
  const stop = new AbortController();
  let timer;
  const heard = new Promise((resolve) => {
    device.addEventListener("advertisementreceived", resolve, { once: true, signal: stop.signal });
    timer = setTimeout(resolve, NEARBY_TIMEOUT_MS); // sem anúncio, o connect() dá o erro certo
  });
  try {
    await device.watchAdvertisements({ signal: stop.signal });
    await heard;
  } catch {
    // Escuta não permitida aqui: segue direto para o connect(), que dá o erro certo.
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}

/** @param {BluetoothDevice} device */
export async function connectGatt(device) {
  if (!seen.has(device)) await waitNearby(device);
  const server = await device.gatt.connect();
  seen.add(device);
  return server;
}
