/** Ligação com a luz pelo Web Bluetooth do navegador. */
import { parsePowerReply, powerQueryPacket } from "./protocol.js";

export const SERVICE_UUID = "69400001-b5a3-f393-e0a9-e50e24dcca99";
const WRITE_UUID = "69400002-b5a3-f393-e0a9-e50e24dcca99";
const NOTIFY_UUID = "69400003-b5a3-f393-e0a9-e50e24dcca99";
const NAME_PREFIXES = Object.freeze(["NW-", "NEEWER"]);
const PACKET_GAP_MS = 60;
const REPLY_TIMEOUT_MS = 1500;

export const UNSUPPORTED_HINT =
  "Este navegador não fala Bluetooth. No Android use o Chrome; no iPhone e no iPad, o app Bluefy.";
export const CHOOSE_HINT = "Toque em Conectar e escolha a luz.";
export const CONNECT_HINT =
  "Não consegui falar com a luz. Confira se ela está ligada, com a chave em BT, e se nenhum outro app ou painel está conectado nela.";

/** Falha de comunicação com a luz, já com uma mensagem para a tela. */
export class LightError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "LightError";
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {{
 *   bluetooth: Bluetooth | undefined,
 *   onChange?: () => void,
 *   sleep?: (ms: number) => Promise<void>,
 *   replyTimeoutMs?: number,
 * }} options
 */
export function createLink({ bluetooth, onChange = () => {}, sleep = wait, replyTimeoutMs = REPLY_TIMEOUT_MS }) {
  let device = null;
  let writer = null;
  let notifier = null;
  let powerWaiters = [];
  let queue = Promise.resolve();

  /** Uma operação de cada vez: a luz embaralha comandos que chegam juntos. */
  function serialized(task) {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  }

  function handleDisconnect() {
    writer = null;
    onChange();
  }

  function handleNotify(event) {
    const view = event.target.value;
    const reply = parsePowerReply(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    if (reply === null) return;
    const waiting = powerWaiters;
    powerWaiters = [];
    for (const finish of waiting) finish(reply);
  }

  /** Troca a característica que avisa as respostas, sem deixar ouvinte na antiga. */
  function listenTo(next) {
    notifier?.removeEventListener("characteristicvaluechanged", handleNotify);
    notifier = next;
    notifier?.addEventListener("characteristicvaluechanged", handleNotify);
  }

  function forget() {
    if (device === null) return;
    device.removeEventListener("gattserverdisconnected", handleDisconnect);
    if (device.gatt.connected) device.gatt.disconnect();
    listenTo(null);
    device = null;
    writer = null;
  }

  /** Abre a lista de aparelhos do navegador. Precisa vir de um toque do usuário. */
  async function choose() {
    if (!bluetooth) throw new LightError(UNSUPPORTED_HINT);
    let picked;
    try {
      picked = await bluetooth.requestDevice({
        filters: [...NAME_PREFIXES.map((namePrefix) => ({ namePrefix })), { services: [SERVICE_UUID] }],
        optionalServices: [SERVICE_UUID],
      });
    } catch (cause) {
      const cancelled = cause instanceof Error && cause.name === "NotFoundError";
      throw new LightError(cancelled ? "Nenhuma luz foi escolhida." : "O navegador não liberou o Bluetooth.", { cause });
    }
    if (picked !== device) forget();
    device = picked;
    device.addEventListener("gattserverdisconnected", handleDisconnect);
  }

  async function open() {
    if (device === null) throw new LightError(CHOOSE_HINT);
    try {
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(SERVICE_UUID);
      const replies = await service.getCharacteristic(NOTIFY_UUID);
      await replies.startNotifications();
      listenTo(replies);
      writer = await service.getCharacteristic(WRITE_UUID);
    } catch (cause) {
      writer = null;
      if (device.gatt.connected) device.gatt.disconnect();
      throw new LightError(CONNECT_HINT, { cause });
    }
    onChange();
  }

  async function writeAll(packets) {
    const target = writer; // a conexão pode cair no meio: cada tentativa usa a sua
    if (target === null) throw new LightError(CONNECT_HINT);
    for (const [index, packet] of packets.entries()) {
      if (index > 0) await sleep(PACKET_GAP_MS);
      await target.writeValueWithoutResponse(packet);
    }
  }

  /** Envia; se a conexão tiver caído no meio, reconecta e tenta mais uma vez. */
  async function deliver(packets) {
    if (writer === null) await open();
    try {
      await writeAll(packets);
    } catch (first) {
      await open();
      try {
        await writeAll(packets);
      } catch (second) {
        throw new LightError(CONNECT_HINT, { cause: new AggregateError([first, second]) });
      }
    }
  }

  function awaitPowerReply() {
    return new Promise((resolve) => {
      const finish = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => {
        powerWaiters = powerWaiters.filter((item) => item !== finish);
        resolve(null);
      }, replyTimeoutMs);
      powerWaiters = [...powerWaiters, finish];
    });
  }

  return Object.freeze({
    get connected() {
      return writer !== null && device !== null && device.gatt.connected;
    },
    /** Há uma luz escolhida, mesmo que a conexão tenha caído. */
    get chosen() {
      return device !== null;
    },
    get name() {
      return device?.name ?? "";
    },
    choose,
    connect: () => serialized(open),
    /** @param {Uint8Array[]} packets */
    send: (packets) => serialized(() => deliver(packets)),
    /** true/false, ou null se a luz não responder a tempo. */
    queryPower: () =>
      serialized(async () => {
        if (writer === null) await open(); // reconectar não pode gastar o tempo da resposta
        const reply = awaitPowerReply();
        await deliver([powerQueryPacket()]);
        return reply;
      }),
    /** Solta a luz para outro aparelho poder conectar; espera o envio em curso. */
    close: () =>
      serialized(async () => {
        forget();
        onChange();
      }),
  });
}
