/** MIDI do mixer: lê os pacotes Bluetooth e traduz em ajustes da luz. */
import { RANGES } from "./protocol.js";

const HIGH_BIT = 0x80;
const SYSEX_START = 0xf0;
const SYSTEM_FIRST = 0xf0;
const REALTIME_FIRST = 0xf8;
const NOTE_ON = 0x90;
const PITCH_BEND = 0xe0;
const PROGRAM_CHANGE = 0xc0;
const CHANNEL_PRESSURE = 0xd0;

// Padrão Mackie Control: cada fader é um canal de pitch bend; transporte são notas.
const FADER_TOP = 127 * 128; // o SMC-Mixer só usa os 7 bits altos
const NOTE_STOP = 93;
const NOTE_PLAY = 94;
const KELVIN_STEP = 100;

const isStatus = (byte) => (byte & HIGH_BIT) !== 0;

function dataLength(status) {
  const kind = status & 0xf0;
  return kind === PROGRAM_CHANGE || kind === CHANNEL_PRESSURE ? 1 : 2;
}

/**
 * Separa as mensagens de um pacote BLE-MIDI. Relógio e SysEx são descartados.
 * @param {Uint8Array} bytes
 * @returns {{ status: number, data: number[] }[]}
 */
export function parseBleMidi(bytes) {
  const messages = [];
  let running = 0; // status que vale para as próximas mensagens; 0 = nenhum
  let at = 1; // o byte 0 é o cabeçalho do pacote
  while (at < bytes.length) {
    if (isStatus(bytes[at])) {
      at += 1; // marca de tempo
      if (at < bytes.length && isStatus(bytes[at])) {
        const status = bytes[at];
        at += 1;
        if (status >= REALTIME_FIRST) continue; // não mexe no status corrente
        running = status >= SYSTEM_FIRST ? 0 : status;
        if (status === SYSEX_START) while (at < bytes.length && !isStatus(bytes[at])) at += 1;
      }
    }
    if (running === 0) {
      while (at < bytes.length && !isStatus(bytes[at])) at += 1;
      continue;
    }
    const data = Array.from(bytes.subarray(at, at + dataLength(running)));
    const cut = data.findIndex(isStatus);
    if (cut !== -1) {
      at += cut; // mensagem cortada: retoma na próxima marca de tempo
      continue;
    }
    if (data.length < dataLength(running)) break;
    messages.push({ status: running, data });
    at += data.length;
  }
  return messages;
}

function scale(field, ratio, step = 1) {
  const { min, max } = RANGES[field];
  return min + Math.round(((max - min) * ratio) / step) * step;
}

/** Faders 1 a 5. Mexer em temperatura ou cor já troca o modo da luz. */
const FADERS = Object.freeze([
  (ratio) => ({ brightness: scale("brightness", ratio) }),
  (ratio) => ({ mode: "cct", kelvin: scale("kelvin", ratio, KELVIN_STEP) }),
  (ratio) => ({ mode: "hsi", hue: scale("hue", ratio) }),
  (ratio) => ({ mode: "hsi", sat: scale("sat", ratio) }),
  (ratio) => ({ speed: scale("speed", ratio) }),
]);

/**
 * @param {{ status: number, data: number[] }} message
 * @returns {{ type: "patch", patch: object } | { type: "power", on: boolean } | null}
 */
export function toAction({ status, data }) {
  const [first, second] = data;
  if ((status & 0xf0) === PITCH_BEND) {
    const fader = FADERS[status & 0x0f];
    return fader ? { type: "patch", patch: fader(Math.min(1, (second * 128 + first) / FADER_TOP)) } : null;
  }
  if (status !== NOTE_ON || second === 0) return null;
  if (first === NOTE_PLAY) return { type: "power", on: true };
  return first === NOTE_STOP ? { type: "power", on: false } : null;
}
