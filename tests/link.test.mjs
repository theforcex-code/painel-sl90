import assert from "node:assert/strict";
import { test } from "node:test";

import { CHOOSE_HINT, LightError, SERVICE_UUID, UNSUPPORTED_HINT, createLink } from "../ble.js";
import { powerPacket, powerQueryPacket, toHex } from "../protocol.js";
import { DEFAULT_SETTINGS, pickUi, restore, serialize } from "../saved.js";
import { DEFAULT_STATE } from "../state.js";

const POWER_ON_REPLY = Uint8Array.of(0x78, 0x02, 0x01, 0x01, 0x7c);

/** Luz de mentira: registra o que foi escrito e deixa simular quedas. */
function fakeLight({ failWrites = 0, replyTo = null } = {}) {
  const log = { written: [], connects: 0, requests: [] };
  let remainingFailures = failWrites;
  const notifier = new EventTarget();
  notifier.startNotifications = async () => {};
  const writer = {
    async writeValueWithoutResponse(packet) {
      if (remainingFailures > 0) {
        remainingFailures -= 1;
        throw new Error("GATT operation failed");
      }
      log.written.push(toHex(packet));
      if (replyTo !== null && toHex(packet) === toHex(powerQueryPacket())) {
        notifier.value = new DataView(replyTo.buffer);
        notifier.dispatchEvent(new Event("characteristicvaluechanged"));
      }
    },
  };
  const service = { getCharacteristic: async (uuid) => (uuid.startsWith("69400003") ? notifier : writer) };
  const device = new EventTarget();
  device.name = "NW-TESTE";
  device.gatt = {
    connected: false,
    async connect() {
      log.connects += 1;
      this.connected = true;
      return { getPrimaryService: async () => service };
    },
    disconnect() {
      this.connected = false;
    },
  };
  const bluetooth = {
    async requestDevice(options) {
      log.requests.push(options);
      return device;
    },
  };
  return { bluetooth, device, log };
}

const noSleep = async () => {};

test("sem Web Bluetooth, escolher a luz explica qual navegador usar", async () => {
  const link = createLink({ bluetooth: undefined });
  await assert.rejects(link.choose(), { name: "LightError", message: UNSUPPORTED_HINT });
});

test("enviar antes de escolher a luz pede para conectar", async () => {
  const link = createLink({ bluetooth: fakeLight().bluetooth });
  await assert.rejects(link.send([powerPacket(true)]), { name: "LightError", message: CHOOSE_HINT });
  assert.equal(link.connected, false);
});

test("cancelar a lista de aparelhos vira uma mensagem simples", async () => {
  const bluetooth = {
    async requestDevice() {
      throw new DOMException("User cancelled", "NotFoundError");
    },
  };
  await assert.rejects(createLink({ bluetooth }).choose(), /Nenhuma luz foi escolhida/);
});

test("procura só luzes Neewer e pede o serviço certo", async () => {
  const light = fakeLight();
  await createLink({ bluetooth: light.bluetooth }).choose();
  const [request] = light.log.requests;
  assert.deepEqual(request.optionalServices, [SERVICE_UUID]);
  assert.deepEqual(request.filters[0], { namePrefix: "NW-" });
});

test("conecta e escreve os pacotes na ordem", async () => {
  const light = fakeLight();
  let changes = 0;
  const link = createLink({ bluetooth: light.bluetooth, sleep: noSleep, onChange: () => (changes += 1) });
  await link.choose();
  await link.connect();
  assert.equal(link.connected, true);
  assert.equal(link.name, "NW-TESTE");
  await link.send([powerPacket(false), powerPacket(true)]);
  assert.deepEqual(light.log.written, ["78810102fc", "78810101fb"]);
  assert.ok(changes >= 1);
});

test("envios simultâneos não se misturam", async () => {
  const light = fakeLight();
  const link = createLink({ bluetooth: light.bluetooth, sleep: () => new Promise((done) => setTimeout(done, 5)) });
  await link.choose();
  await Promise.all([
    link.send([powerPacket(false), powerPacket(false)]),
    link.send([powerPacket(true), powerPacket(true)]),
  ]);
  assert.deepEqual(light.log.written, ["78810102fc", "78810102fc", "78810101fb", "78810101fb"]);
});

test("se a escrita falha, reconecta e tenta mais uma vez", async () => {
  const light = fakeLight({ failWrites: 1 });
  const link = createLink({ bluetooth: light.bluetooth, sleep: noSleep });
  await link.choose();
  await link.send([powerPacket(true)]);
  assert.equal(light.log.connects, 2);
  assert.deepEqual(light.log.written, ["78810101fb"]);
});

test("duas falhas seguidas viram erro com orientação", async () => {
  const light = fakeLight({ failWrites: 2 });
  const link = createLink({ bluetooth: light.bluetooth, sleep: noSleep });
  await link.choose();
  await assert.rejects(link.send([powerPacket(true)]), (error) => error instanceof LightError && /chave em BT/.test(error.message));
});

test("consulta de energia devolve a resposta da luz, ou null se ela calar", async () => {
  const answering = fakeLight({ replyTo: POWER_ON_REPLY });
  const talkative = createLink({ bluetooth: answering.bluetooth, sleep: noSleep });
  await talkative.choose();
  assert.equal(await talkative.queryPower(), true);

  const silent = createLink({ bluetooth: fakeLight().bluetooth, sleep: noSleep, replyTimeoutMs: 10 });
  await silent.choose();
  assert.equal(await silent.queryPower(), null);
});

test("queda da conexão é percebida; fechar solta a luz", async () => {
  const light = fakeLight();
  const link = createLink({ bluetooth: light.bluetooth, sleep: noSleep });
  await link.choose();
  await link.connect();
  light.device.gatt.connected = false;
  light.device.dispatchEvent(new Event("gattserverdisconnected"));
  assert.equal(link.connected, false);
  assert.equal(link.chosen, true);
  await link.close();
  assert.equal(link.chosen, false);
});

test("a consulta de energia reconecta antes de começar a contar o tempo da resposta", async () => {
  const light = fakeLight({ replyTo: POWER_ON_REPLY });
  const connect = light.device.gatt.connect.bind(light.device.gatt);
  light.device.gatt.connect = async () => {
    await new Promise((done) => setTimeout(done, 40)); // reconexão mais lenta que o prazo
    return connect();
  };
  const link = createLink({ bluetooth: light.bluetooth, sleep: noSleep, replyTimeoutMs: 15 });
  await link.choose();
  assert.equal(await link.queryPower(), true);
});

test("fechar espera o envio em curso terminar", async () => {
  const light = fakeLight();
  const link = createLink({ bluetooth: light.bluetooth, sleep: () => new Promise((done) => setTimeout(done, 5)) });
  await link.choose();
  await link.connect();
  const sending = link.send([powerPacket(false), powerPacket(true)]);
  const closing = link.close();
  await Promise.all([sending, closing]);
  assert.deepEqual(light.log.written, ["78810102fc", "78810101fb"]);
  assert.equal(link.chosen, false);
});

test("o que foi salvo volta igual; salvo estragado cai no padrão", () => {
  const settings = { variant: "hybrid", mac: "AA:BB:CC:DD:EE:FF" };
  const ui = pickUi({ ...DEFAULT_STATE, mode: "hsi", hue: 200, brightness: 80 });
  assert.deepEqual(restore(serialize(settings, ui)), { settings, ui });

  const defaults = { settings: DEFAULT_SETTINGS, ui: pickUi(DEFAULT_STATE) };
  const broken = [
    null,
    "",
    "{não é json",
    "{}",
    JSON.stringify({ settings: { variant: "turbo", mac: "" }, ui }),
    JSON.stringify({ settings: { variant: "infinity", mac: "zz" }, ui }),
    JSON.stringify({ settings, ui: { ...ui, brightness: 900 } }),
    JSON.stringify({ settings, ui: { ...ui, mode: "disco" } }),
  ];
  for (const raw of broken) assert.deepEqual(restore(raw), defaults, String(raw));
});
