import assert from "node:assert/strict";
import { test } from "node:test";

import { createKeeper } from "../keeper.js";
import { parseBleMidi, toAction } from "../midi.js";
import { MIDI_SERVICE_UUID, createMixer } from "../mixer.js";
import { connectGatt } from "../nearby.js";
import { DEFAULT_STATE, nextState } from "../state.js";
import { createLink } from "../ble.js";

const bytes = (hex) => Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));
const action = (status, ...data) => toAction({ status, data });

test("lê os pacotes que o SMC-Mixer mandou de verdade", () => {
  assert.deepEqual(parseBleMidi(bytes("8080e7004c")), [{ status: 0xe7, data: [0x00, 0x4c] }]);
  assert.deepEqual(parseBleMidi(bytes("8080e0007e")), [{ status: 0xe0, data: [0x00, 0x7e] }]);
});

test("várias mensagens no mesmo pacote, com e sem repetir o status", () => {
  const fader = (value) => ({ status: 0xe0, data: [0, value] });
  assert.deepEqual(parseBleMidi(bytes("8080e0001081e00011")), [fader(0x10), fader(0x11)]);
  assert.deepEqual(parseBleMidi(bytes("8080e00010810011")), [fader(0x10), fader(0x11)]);
  assert.deepEqual(parseBleMidi(bytes("8080e000100011")), [fader(0x10), fader(0x11)]);
});

test("relógio e SysEx são pulados sem atrapalhar o resto; pacote cortado não quebra", () => {
  const play = { status: 0x90, data: [0x5e, 0x7f] };
  assert.deepEqual(parseBleMidi(bytes("8080f881905e7f")), [play]);
  assert.deepEqual(parseBleMidi(bytes("8080f000006681f782905e7f")), [play]);
  for (const hex of ["80", "8080", "8080e0", "8080e000", "800102"]) assert.deepEqual(parseBleMidi(bytes(hex)), []);
  assert.deepEqual(parseBleMidi(new Uint8Array()), []);
});

test("cada fader cobre a faixa inteira do seu ajuste", () => {
  assert.deepEqual(action(0xe0, 0, 0), { type: "patch", patch: { brightness: 0 } });
  assert.deepEqual(action(0xe0, 0, 127), { type: "patch", patch: { brightness: 100 } });
  assert.deepEqual(action(0xe0, 127, 127), { type: "patch", patch: { brightness: 100 } });
  assert.deepEqual(action(0xe1, 0, 0), { type: "patch", patch: { mode: "cct", kelvin: 2500 } });
  assert.deepEqual(action(0xe1, 0, 127), { type: "patch", patch: { mode: "cct", kelvin: 10000 } });
  assert.deepEqual(action(0xe2, 0, 127), { type: "patch", patch: { mode: "hsi", hue: 360 } });
  assert.deepEqual(action(0xe3, 0, 127), { type: "patch", patch: { mode: "hsi", sat: 100 } });
  assert.deepEqual(action(0xe4, 0, 0), { type: "patch", patch: { speed: 1 } });
  assert.deepEqual(action(0xe4, 0, 127), { type: "patch", patch: { speed: 10 } });
});

test("toda posição de fader vira um ajuste que o painel aceita", () => {
  for (let channel = 0; channel < 5; channel += 1) {
    for (let value = 0; value < 128; value += 1) nextState(DEFAULT_STATE, action(0xe0 + channel, 0, value).patch);
  }
});

test("Play liga, Stop desliga; soltar o botão e o resto não fazem nada", () => {
  assert.deepEqual(action(0x90, 94, 127), { type: "power", on: true });
  assert.deepEqual(action(0x90, 93, 127), { type: "power", on: false });
  assert.equal(action(0x90, 94, 0), null);
  assert.equal(action(0x90, 10, 127), null);
  assert.equal(action(0xe7, 0, 64), null);
  assert.equal(action(0xb0, 16, 1), null);
});

function fakeMixer(name = "SMC-Mixer") {
  const log = { connects: 0, requests: [] };
  const input = new EventTarget();
  input.startNotifications = async () => {};
  const device = new EventTarget();
  device.name = name;
  device.gatt = {
    connected: false,
    async connect() {
      log.connects += 1;
      this.connected = true;
      return { getPrimaryService: async () => ({ getCharacteristic: async () => input }) };
    },
    disconnect() {
      this.connected = false;
      device.dispatchEvent(new Event("gattserverdisconnected"));
    },
  };
  const play = (hex) => {
    input.value = new DataView(bytes(hex).buffer);
    input.dispatchEvent(new Event("characteristicvaluechanged"));
  };
  const bluetooth = { requestDevice: async (options) => (log.requests.push(options), device) };
  return { bluetooth, device, log, play };
}

test("o mixer conecta, entrega as mensagens e para de entregar depois de solto", async () => {
  const fake = fakeMixer();
  const heard = [];
  const mixer = createMixer({ bluetooth: fake.bluetooth, onMessage: (message) => heard.push(message) });
  await mixer.choose();
  assert.ok(fake.log.requests[0].optionalServices.includes(MIDI_SERVICE_UUID));
  await mixer.connect();
  assert.equal(mixer.connected, true);
  fake.play("8080e0007f");
  mixer.close();
  fake.play("8080e00000");
  assert.deepEqual(heard, [{ status: 0xe0, data: [0, 127] }]);
  assert.equal(mixer.chosen, false);
});

test("com a lista de aparelhos lembrados, cada um acha o seu sem abrir a janela", async () => {
  const light = fakeMixer("NW-TESTE").device;
  const { device, log } = fakeMixer();
  const bluetooth = { getDevices: async () => [light, device] };
  const mixer = createMixer({ bluetooth, onMessage: () => {} });
  assert.equal(await mixer.restore(), true);
  await mixer.connect();
  assert.equal(mixer.name, "SMC-Mixer");
  assert.equal(log.connects, 1);

  const link = createLink({ bluetooth });
  assert.equal(await link.restore(), true);
  assert.equal(link.name, "NW-TESTE");
});

test("navegador que não lembra aparelhos: restore só diz que não achou", async () => {
  const { bluetooth } = fakeMixer();
  assert.equal(await createMixer({ bluetooth, onMessage: () => {} }).restore(), false);
  assert.equal(await createLink({ bluetooth: undefined }).restore(), false);
});

test("aparelho lembrado é esperado por perto antes de conectar; depois, não mais", async () => {
  const { device, log } = fakeMixer();
  let watches = 0;
  device.watchAdvertisements = async () => {
    watches += 1;
    setTimeout(() => device.dispatchEvent(new Event("advertisementreceived")), 5);
  };
  await connectGatt(device);
  await connectGatt(device);
  assert.equal(watches, 1);
  assert.equal(log.connects, 2);
});

test("depois de uma queda, tenta de novo até conseguir", async () => {
  const target = { chosen: true, connected: false };
  let tries = 0;
  await new Promise((done) => {
    const keeper = createKeeper({
      target,
      delayMs: 1,
      reconnect: async () => {
        tries += 1;
        if (tries < 3) throw new Error("ainda não");
        target.connected = true;
        done();
      },
    });
    keeper.check();
    keeper.check(); // chamada repetida não abre uma segunda fila de tentativas
  });
  await new Promise((done) => setTimeout(done, 15));
  assert.equal(tries, 3);
});

test("se o usuário soltou o aparelho, não insiste", async () => {
  const target = { chosen: true, connected: false };
  let tries = 0;
  const keeper = createKeeper({ target, delayMs: 2, reconnect: async () => { tries += 1; } });
  keeper.check();
  target.chosen = false;
  await new Promise((done) => setTimeout(done, 15));
  assert.equal(tries, 0);
});
