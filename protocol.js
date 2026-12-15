/**
 * Pacotes Bluetooth da Neewer SL90: funções puras, sem I/O.
 *
 * Porte de painel-sl90/protocol.py. tests/golden.json guarda os bytes que a
 * versão em Python gera e os testes exigem que estes sejam idênticos.
 */

const PREFIX = 0x78;
const OP_POWER = 0x81;
const OP_POWER_QUERY = 0x85;
const OP_HSI = 0x86;
const OP_CCT = 0x87;
const OP_SCENE_LEGACY = 0x88;
const OP_SCENE = 0x8b;
const OP_INFINITY_HSI = 0x8f;
const OP_INFINITY_CCT = 0x90;
const OP_INFINITY_SCENE = 0x91;
const REPLY_POWER = 0x02;

const POWER_ON = 0x01;
const POWER_OFF = 0x02;
const GM_NEUTRAL = 50;
const INFINITY_CCT_TRAILER = 4;
const DEFAULT_SPARKS = 5;
const COP_RED_AND_BLUE = 2;
const MULTICOLOR = 1;
const MAC_LENGTH = 6;

export const RANGES = Object.freeze({
  brightness: Object.freeze({ label: "brilho", min: 0, max: 100 }),
  kelvin: Object.freeze({ label: "temperatura", min: 2500, max: 10000 }),
  hue: Object.freeze({ label: "matiz", min: 0, max: 360 }),
  sat: Object.freeze({ label: "saturação", min: 0, max: 100 }),
  speed: Object.freeze({ label: "velocidade", min: 1, max: 10 }),
});

export const VARIANTS = Object.freeze(["infinity", "hybrid", "legacy"]);

/** Valor fora do que a luz aceita. */
export class ProtocolError extends Error {
  constructor(message) {
    super(message);
    this.name = "ProtocolError";
  }
}

/**
 * @param {keyof typeof RANGES} field
 * @param {unknown} value
 * @returns {number}
 */
export function checkRange(field, value) {
  const { label, min, max } = RANGES[field];
  if (!Number.isInteger(value)) throw new ProtocolError(`${label} precisa ser um número inteiro`);
  if (value < min || value > max) throw new ProtocolError(`${label} precisa ficar entre ${min} e ${max}`);
  return value;
}

/** @param {unknown} variant */
export function checkVariant(variant) {
  if (!VARIANTS.includes(variant)) throw new ProtocolError(`protocolo desconhecido: ${String(variant)}`);
  return variant;
}

/** @param {number[]} body @returns {Uint8Array} */
function withChecksum(body) {
  if (body.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 0xff)) {
    throw new ProtocolError("byte fora do intervalo 0-255");
  }
  const sum = body.reduce((total, byte) => total + byte, 0);
  return Uint8Array.from([...body, sum & 0xff]);
}

/** @param {Uint8Array} packet */
export const toHex = (packet) => Array.from(packet, (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * "aabbccddeeff", "AA-BB-..." ou "AA:BB:..." viram "AA:BB:CC:DD:EE:FF".
 * @param {unknown} text
 * @returns {string}
 */
export function normalizeMac(text) {
  const compact = typeof text === "string" ? text.trim().replace(/[:\-\s]/g, "") : "";
  if (!/^[0-9a-fA-F]{12}$/.test(compact)) {
    throw new ProtocolError("endereço da luz inválido: são 12 caracteres, como D4:BA:71:00:00:00");
  }
  return compact.toUpperCase().match(/../g).join(":");
}

/** @param {unknown} text @returns {number[]} */
export const parseMac = (text) => normalizeMac(text).split(":").map((part) => parseInt(part, 16));

const hueBytes = (hue) => [hue & 0xff, (hue >> 8) & 0xff];

/** Mesma conta do round() do Python: metade exata vai para o número par. */
function kelvinByte(kelvin) {
  const value = checkRange("kelvin", kelvin);
  const whole = Math.floor(value / 100);
  const rest = value % 100;
  if (rest !== 50) return rest > 50 ? whole + 1 : whole;
  return whole + (whole % 2);
}

const LOOP_TEMPS = Object.freeze([kelvinByte(RANGES.kelvin.min), kelvinByte(RANGES.kelvin.max)]);

/** @param {boolean} on */
export const powerPacket = (on) => withChecksum([PREFIX, OP_POWER, 1, on ? POWER_ON : POWER_OFF]);

export const powerQueryPacket = () => withChecksum([PREFIX, OP_POWER_QUERY, 0]);

/**
 * true/false para ligada/desligada; null se não for resposta de energia.
 * @param {Uint8Array} data
 * @returns {boolean | null}
 */
export function parsePowerReply(data) {
  if (data.length < 4 || data[0] !== PREFIX || data[1] !== REPLY_POWER) return null;
  if (data[3] === POWER_ON) return true;
  return data[3] === POWER_OFF ? false : null;
}

function infinity(opcode, mac, payload) {
  if (!Array.isArray(mac) || mac.length !== MAC_LENGTH) {
    throw new ProtocolError("Falta o endereço da luz: preencha o campo Endereço, no rodapé.");
  }
  return withChecksum([PREFIX, opcode, mac.length + payload.length, ...mac, ...payload]);
}

/**
 * @param {string} variant
 * @param {number[]} mac
 * @param {{ brightness: number, kelvin: number }} values
 */
export function cctPacket(variant, mac, { brightness, kelvin }) {
  const level = checkRange("brightness", brightness);
  const temp = kelvinByte(kelvin);
  if (variant === "infinity") {
    return infinity(OP_INFINITY_CCT, mac, [OP_CCT, level, temp, GM_NEUTRAL, INFINITY_CCT_TRAILER]);
  }
  if (variant === "hybrid") return withChecksum([PREFIX, OP_CCT, 3, level, temp, GM_NEUTRAL]);
  return withChecksum([PREFIX, OP_CCT, 2, level, temp]);
}

/**
 * @param {string} variant
 * @param {number[]} mac
 * @param {{ hue: number, sat: number, brightness: number }} values
 */
export function hsiPacket(variant, mac, { hue, sat, brightness }) {
  const params = [
    ...hueBytes(checkRange("hue", hue)),
    checkRange("sat", sat),
    checkRange("brightness", brightness),
  ];
  if (variant === "infinity") return infinity(OP_INFINITY_HSI, mac, [OP_HSI, ...params]);
  return withChecksum([PREFIX, OP_HSI, params.length, ...params]);
}

/**
 * Valores do painel que os efeitos reaproveitam, já conferidos.
 * @param {{ brightness: number, kelvin: number, hue: number, sat: number, speed: number }} state
 */
export function sceneSettings(state) {
  const brightness = checkRange("brightness", state.brightness);
  const hue = checkRange("hue", state.hue);
  return Object.freeze({
    brightness,
    temp: kelvinByte(state.kelvin),
    floor: Math.floor(brightness / 4), // brilho mínimo dos efeitos que oscilam
    huePair: hueBytes(hue),
    sat: checkRange("sat", state.sat),
    speed: checkRange("speed", state.speed),
  });
}

const scene = (name, build, legacyId = null) => Object.freeze({ name, build, legacyId });

const SCENES = Object.freeze({
  1: scene("Relâmpago", (s) => [1, s.brightness, s.temp, s.speed], 7),
  2: scene("Paparazzi", (s) => [2, s.brightness, s.temp, GM_NEUTRAL, s.speed], 8),
  3: scene("Lâmpada com defeito", (s) => [3, s.brightness, s.temp, GM_NEUTRAL, s.speed]),
  4: scene("Explosão", (s) => [4, s.brightness, s.temp, GM_NEUTRAL, s.speed, DEFAULT_SPARKS]),
  5: scene("Solda", (s) => [5, s.floor, s.brightness, s.temp, GM_NEUTRAL, s.speed]),
  6: scene("Flash branco", (s) => [6, s.brightness, s.temp, GM_NEUTRAL, s.speed]),
  7: scene("Flash de cor", (s) => [7, s.brightness, ...s.huePair, s.sat, s.speed]),
  8: scene("Pulso branco", (s) => [8, s.brightness, s.temp, GM_NEUTRAL, s.speed], 2),
  9: scene("Pulso de cor", (s) => [9, s.brightness, ...s.huePair, s.sat, s.speed]),
  10: scene("Polícia", (s) => [10, s.brightness, COP_RED_AND_BLUE, s.speed], 1),
  11: scene("Vela", (s) => [11, s.floor, s.brightness, s.temp, GM_NEUTRAL, s.speed, DEFAULT_SPARKS], 6),
  12: scene("Ciclo de cores", (s) => [12, s.brightness, ...hueBytes(0), ...hueBytes(360), s.speed], 4),
  13: scene("Ciclo de brancos", (s) => [13, s.brightness, ...LOOP_TEMPS, s.speed]),
  14: scene("Respiração branca", (s) => [14, 0, s.floor, s.brightness, 0, 0, s.temp, s.speed]),
  15: scene("Respiração de cor", (s) => [14, 1, s.floor, s.brightness, ...s.huePair, 0, s.speed]),
  16: scene("Televisão", (s) => [15, s.floor, s.brightness, s.temp, GM_NEUTRAL, s.speed], 9),
  17: scene("Fogos", (s) => [16, s.brightness, MULTICOLOR, s.speed, DEFAULT_SPARKS]),
  18: scene("Festa", (s) => [17, s.brightness, MULTICOLOR, s.speed], 5),
});

/** Para a tela: número, nome e se existe no protocolo clássico. */
export const SCENE_LIST = Object.freeze(
  Object.entries(SCENES).map(([id, item]) =>
    Object.freeze({ id: Number(id), name: item.name, classic: item.legacyId !== null }),
  ),
);

/** Aceita só inteiros de verdade: true e "1" não são efeitos. */
export function checkSceneId(sceneId) {
  if (!Number.isInteger(sceneId) || !Object.hasOwn(SCENES, sceneId)) {
    throw new ProtocolError(`efeito desconhecido: ${String(sceneId)}`);
  }
  return sceneId;
}

/**
 * @param {string} variant
 * @param {number[]} mac
 * @param {number} sceneId
 * @param {ReturnType<typeof sceneSettings>} settings
 */
export function scenePacket(variant, mac, sceneId, settings) {
  const chosen = SCENES[checkSceneId(sceneId)];
  if (variant === "legacy") {
    if (chosen.legacyId === null) {
      throw new ProtocolError(`o efeito “${chosen.name}” não existe no protocolo clássico`);
    }
    return withChecksum([PREFIX, OP_SCENE_LEGACY, 2, settings.brightness, chosen.legacyId]);
  }
  const params = chosen.build(settings);
  if (variant === "infinity") return infinity(OP_INFINITY_SCENE, mac, [OP_SCENE, ...params]);
  return withChecksum([PREFIX, OP_SCENE, params.length, ...params]);
}

/** O projeto de referência desliga e liga a luz antes de um efeito Infinity. */
export const sceneNeedsPowerCycle = (variant) => variant === "infinity";
