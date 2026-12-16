import assert from "node:assert/strict";
import { test } from "node:test";

import { createAwake } from "../awake.js";
import { createLink } from "../ble.js";
import { parseBleMidi } from "../midi.js";
import { createMixer } from "../mixer.js";
import { connectGatt } from "../nearby.js";

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** Aparelho cuja conexão só termina quando o teste manda. */
function slowDevice(name, { instant = false } = {}) {
  const port = new EventTarget();
  port.startNotifications = async () => {};
  port.writeValueWithoutResponse = async () => {};
  const device = new EventTarget();
  device.name = name;
  device.connects = 0;
  device.finish = () => {};
  device.gatt = {
    connected: false,
    async connect() {
      device.connects += 1;
      if (!instant) await new Promise((resolve) => (device.finish = resolve));
      this.connected = true;
      return { getPrimaryService: async () => ({ getCharacteristic: async () => port }) };
    },
    disconnect() {
      this.connected = false;
    },
  };
  return device;
}

const KINDS = {
  luz: { name: "NW-", create: (bluetooth) => createLink({ bluetooth }) },
  mixer: { name: "SMC-", create: (bluetooth) => createMixer({ bluetooth, onMessage: () => {} }) },
};

for (const [kind, { name, create }] of Object.entries(KINDS)) {
  test(`${kind}: trocar de aparelho durante a conexão fica com o novo e solta o antigo`, async () => {
    const first = slowDevice(`${name}A`);
    const second = slowDevice(`${name}B`, { instant: true });
    const picks = [first, second];
    const target = create({ requestDevice: async () => picks.shift() });
    await target.choose();
    const stale = assert.rejects(target.connect(), { name: "LightError" });
    await tick();
    await target.choose();
    const fresh = target.connect();
    first.finish();
    await stale;
    await fresh;
    assert.equal(target.name, `${name}B`);
    assert.equal(target.connected, true);
    assert.equal(first.gatt.connected, false);
  });

  test(`${kind}: parar de tentar vale na hora, e a conexão atrasada não volta`, async () => {
    const device = slowDevice(`${name}A`);
    const target = create({ requestDevice: async () => device });
    await target.choose();
    const stale = assert.rejects(target.connect(), { name: "LightError" });
    await tick();
    await target.close();
    assert.equal(target.chosen, false);
    device.finish();
    await stale;
    assert.equal(target.connected, false);
    assert.equal(device.gatt.connected, false);
  });

  test(`${kind}: duas conexões pedidas juntas viram uma só`, async () => {
    const device = slowDevice(`${name}A`, { instant: true });
    const target = create({ requestDevice: async () => device });
    await target.choose();
    await Promise.all([target.connect(), target.connect()]);
    assert.equal(device.connects, 1);
  });

  test(`${kind}: o aparelho lembrado não toma o lugar do que o usuário acabou de escolher`, async () => {
    const known = slowDevice(`${name}VELHO`);
    const picked = slowDevice(`${name}NOVO`);
    const bluetooth = { requestDevice: async () => picked, getDevices: async () => (await tick(5), [known]) };
    const target = create(bluetooth);
    const restoring = target.restore();
    await target.choose();
    assert.equal(await restoring, false);
    assert.equal(target.name, `${name}NOVO`);
  });
}

test("aparelho lembrado sem nome não é tratado como mixer", async () => {
  const mixer = createMixer({ bluetooth: { getDevices: async () => [slowDevice("")] }, onMessage: () => {} });
  assert.equal(await mixer.restore(), false);
});

test("se o navegador recusar a escuta de anúncios, conecta direto", async () => {
  const device = slowDevice("NW-A", { instant: true });
  device.watchAdvertisements = async () => {
    throw new DOMException("sem suporte", "NotSupportedError");
  };
  await connectGatt(device);
  assert.equal(device.connects, 1);
});

test("mensagem cortada no meio do pacote não leva as seguintes junto", () => {
  const packet = Uint8Array.of(0x80, 0x80, 0xe0, 0x10, 0x81, 0x90, 0x5e, 0x7f);
  assert.deepEqual(parseBleMidi(packet), [{ status: 0x90, data: [0x5e, 0x7f] }]);
});

test("a tela é liberada mesmo se o mixer sair enquanto o pedido estava em curso", async () => {
  const locks = [];
  let needed = true;
  const wakeLock = {
    async request() {
      await tick(5);
      const lock = { released: false, release: async () => { lock.released = true; } };
      locks.push(lock);
      return lock;
    },
  };
  const awake = createAwake({ wakeLock, isNeeded: () => needed });
  awake.update();
  awake.update();
  await tick();
  needed = false;
  await awake.update();
  assert.equal(locks.length, 1);
  assert.equal(locks[0].released, true);
});

test("sem suporte ou com o pedido negado, manter a tela acesa não dá erro", async () => {
  await createAwake({ wakeLock: undefined, isNeeded: () => true }).update();
  const denied = { request: async () => { throw new DOMException("bateria", "NotAllowedError"); } };
  await createAwake({ wakeLock: denied, isNeeded: () => true }).update();
});
