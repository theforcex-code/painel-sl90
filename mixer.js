/** Ligação com um controlador MIDI por Bluetooth (testado com o M-VAVE SMC-Mixer). */
import { LightError, UNSUPPORTED_HINT, isLightName } from "./ble.js";
import { parseBleMidi } from "./midi.js";
import { connectGatt, findKnown, markNearby } from "./nearby.js";

export const MIDI_SERVICE_UUID = "03b80e5a-ede8-4b33-a751-6ce34ec4c700";
const MIDI_IO_UUID = "7772e5db-3868-4112-a1a9-f2669d106bf3";
const MIXER_HINT =
  "Não consegui conectar no mixer. Confira se ele está ligado, com o Bluetooth ativo, e se nenhum outro app está usando ele.";

/**
 * @param {{
 *   bluetooth: Bluetooth | undefined,
 *   onMessage: (message: { status: number, data: number[] }) => void,
 *   onChange?: () => void,
 * }} options
 */
export function createMixer({ bluetooth, onMessage, onChange = () => {} }) {
  let device = null;
  let input = null;
  let queue = Promise.resolve();

  function handleNotify(event) {
    const view = event.target.value;
    parseBleMidi(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)).forEach(onMessage);
  }

  function listenTo(next) {
    input?.removeEventListener("characteristicvaluechanged", handleNotify);
    input = next;
    input?.addEventListener("characteristicvaluechanged", handleNotify);
  }

  function handleDisconnect() {
    listenTo(null);
    onChange();
  }

  function forget() {
    if (device === null) return;
    device.removeEventListener("gattserverdisconnected", handleDisconnect);
    listenTo(null);
    device.gatt.disconnect(); // também cancela uma conexão ainda em curso
    device = null;
  }

  function adopt(next) {
    if (next !== device) forget();
    device = next;
    device.addEventListener("gattserverdisconnected", handleDisconnect);
  }

  /** Abre a lista de aparelhos do navegador. Precisa vir de um toque do usuário. */
  async function choose() {
    if (!bluetooth) throw new LightError(UNSUPPORTED_HINT);
    let picked;
    try {
      picked = await bluetooth.requestDevice({
        filters: [{ services: [MIDI_SERVICE_UUID] }, { namePrefix: "SMC" }],
        optionalServices: [MIDI_SERVICE_UUID],
      });
    } catch (cause) {
      const cancelled = cause instanceof Error && cause.name === "NotFoundError";
      throw new LightError(cancelled ? "Nenhum mixer foi escolhido." : "O navegador não liberou o Bluetooth.", { cause });
    }
    adopt(picked);
    markNearby(picked);
  }

  const isOpen = () => input !== null && device !== null && device.gatt.connected;

  async function open() {
    if (isOpen()) return;
    const target = device; // pode ser trocado ou solto enquanto a conexão não termina
    if (target === null) throw new LightError("Toque em Conectar mixer e escolha o aparelho.");
    try {
      const server = await connectGatt(target);
      const service = await server.getPrimaryService(MIDI_SERVICE_UUID);
      const notes = await service.getCharacteristic(MIDI_IO_UUID);
      await notes.startNotifications();
      if (device !== target) throw new Error("O mixer foi trocado ou solto durante a conexão.");
      listenTo(notes);
    } catch (cause) {
      if (device === target) listenTo(null);
      if (target.gatt.connected) target.gatt.disconnect();
      throw new LightError(MIXER_HINT, { cause });
    }
    onChange();
  }

  /** Uma conexão de cada vez: o toque do usuário e a reconexão podem coincidir. */
  function connect() {
    const run = queue.then(open);
    queue = run.catch(() => {}); // o erro chega a quem chamou, pelo retorno
    return run;
  }

  return Object.freeze({
    get connected() {
      return isOpen();
    },
    get chosen() {
      return device !== null;
    },
    get name() {
      return device?.name ?? "";
    },
    choose,
    connect,
    /** Retoma o mixer liberado em outra abertura; false se não houver. */
    async restore() {
      const known = await findKnown(bluetooth, (name) => name !== "" && !isLightName(name));
      if (known === null || device !== null) return false; // a escolha do usuário vale mais
      adopt(known);
      return true;
    },
    async close() {
      forget();
      onChange();
    },
  });
}
