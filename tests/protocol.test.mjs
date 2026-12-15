import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  ProtocolError,
  SCENE_LIST,
  normalizeMac,
  parseMac,
  parsePowerReply,
  powerPacket,
  powerQueryPacket,
  toHex,
} from "../protocol.js";
import { DEFAULT_STATE, nextState, packetsFor } from "../state.js";

const golden = JSON.parse(readFileSync(new URL("./golden.json", import.meta.url), "utf8"));
const mac = parseMac(golden.mac);

test("pacotes de energia iguais aos do painel do PC", () => {
  assert.equal(toHex(powerPacket(true)), golden.powerOn);
  assert.equal(toHex(powerPacket(false)), golden.powerOff);
  assert.equal(toHex(powerQueryPacket()), golden.powerQuery);
});

test("lista de efeitos igual à do painel do PC", () => {
  assert.deepEqual(SCENE_LIST, golden.scenes);
});

test("toda transição gera os mesmos bytes do painel do PC", () => {
  assert.ok(golden.transitions.length > 500);
  for (const item of golden.transitions) {
    const label = `${item.variant} ${JSON.stringify(item.next)}`;
    const build = () => packetsFor(item.prev, item.next, item.variant, item.variant === "infinity" ? mac : []);
    if (item.error) {
      assert.throws(build, ProtocolError, label);
      continue;
    }
    const plan = build();
    assert.deepEqual(plan.packets.map(toHex), item.packets, label);
    assert.equal(plan.cyclesPower, item.cyclesPower, label);
  }
});

test("lê a resposta de energia da luz", () => {
  assert.equal(parsePowerReply(Uint8Array.of(0x78, 0x02, 0x01, 0x01, 0x7c)), true);
  assert.equal(parsePowerReply(Uint8Array.of(0x78, 0x02, 0x01, 0x02, 0x7d)), false);
  assert.equal(parsePowerReply(Uint8Array.of(0x78, 0x01, 0x01, 0x00, 0x7a)), null);
  assert.equal(parsePowerReply(Uint8Array.of(0x78, 0x02)), null);
});

test("aceita o endereço com ou sem dois-pontos e rejeita o resto", () => {
  assert.equal(normalizeMac("aabbccddeeff"), "AA:BB:CC:DD:EE:FF");
  assert.equal(normalizeMac(" aa-bb-cc-dd-ee-ff "), "AA:BB:CC:DD:EE:FF");
  assert.equal(normalizeMac("AA:BB:CC:DD:EE:FF"), "AA:BB:CC:DD:EE:FF");
  assert.deepEqual(parseMac("AA:BB:CC:DD:EE:FF"), [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
  for (const bad of ["", "AA:BB:CC:DD:EE", "AABBCCDDEEFG", "AA:BB:CC:DD:EE:FF:00", null, 12]) {
    assert.throws(() => normalizeMac(bad), ProtocolError, String(bad));
  }
});

test("Infinity sem endereço é recusado com uma mensagem que diz o que falta", () => {
  const next = { ...DEFAULT_STATE, mode: "hsi" };
  assert.throws(() => packetsFor(DEFAULT_STATE, next, "infinity", []), /endereço/i);
});

test("nextState aplica só campos conhecidos e valores dentro da faixa", () => {
  const next = nextState(DEFAULT_STATE, { mode: "hsi", hue: 120, brightness: 64 });
  assert.deepEqual(next, { ...DEFAULT_STATE, mode: "hsi", hue: 120, brightness: 64 });
  assert.notEqual(next, DEFAULT_STATE);
  assert.equal(DEFAULT_STATE.mode, "cct");
  const rejected = [
    { brightness: 500 },
    { brightness: 12.5 },
    { kelvin: 2400 },
    { hue: 361 },
    { speed: 0 },
    { scene: 19 },
    { scene: true },
    { scene: "1" },
    { mode: "disco" },
    { volume: 3 },
    { power: true },
  ];
  for (const patch of rejected) {
    assert.throws(() => nextState(DEFAULT_STATE, patch), ProtocolError, JSON.stringify(patch));
  }
});

test("protocolo desconhecido é recusado", () => {
  assert.throws(() => packetsFor(DEFAULT_STATE, DEFAULT_STATE, "turbo", mac), ProtocolError);
});
