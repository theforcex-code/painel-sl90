/** Estado do painel e tradução de uma mudança na tela em pacotes para a luz. */
import {
  ProtocolError,
  cctPacket,
  checkSceneId,
  checkVariant,
  hsiPacket,
  powerPacket,
  sceneNeedsPowerCycle,
  scenePacket,
  sceneSettings,
} from "./protocol.js";

export const MODES = Object.freeze(["cct", "hsi", "scene"]);
export const UI_FIELDS = Object.freeze(["mode", "brightness", "kelvin", "hue", "sat", "scene", "speed"]);

/** Último estado enviado. A luz não informa cor nem brilho, só se está ligada. */
export const DEFAULT_STATE = Object.freeze({
  power: null,
  mode: "cct",
  brightness: 30,
  kelvin: 5600,
  hue: 0,
  sat: 100,
  scene: 1,
  speed: 5,
});

/**
 * Novo estado com os campos pedidos; rejeita o que não reconhece.
 * @param {typeof DEFAULT_STATE} state
 * @param {Record<string, unknown>} patch
 * @returns {typeof DEFAULT_STATE}
 */
export function nextState(state, patch) {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
    throw new ProtocolError("pedido inválido");
  }
  const unknown = Object.keys(patch).find((key) => !UI_FIELDS.includes(key));
  if (unknown !== undefined) throw new ProtocolError(`campo desconhecido: ${unknown}`);
  const candidate = { ...state, ...patch };
  if (!MODES.includes(candidate.mode)) throw new ProtocolError(`modo desconhecido: ${String(candidate.mode)}`);
  sceneSettings(candidate);
  checkSceneId(candidate.scene);
  return Object.freeze(candidate);
}

/**
 * @param {typeof DEFAULT_STATE} prev
 * @param {typeof DEFAULT_STATE} next
 * @param {string} variant
 * @param {number[]} mac
 * @returns {{ packets: Uint8Array[], cyclesPower: boolean }}
 */
export function packetsFor(prev, next, variant, mac) {
  checkVariant(variant);
  if (next.mode === "cct") {
    return { packets: [cctPacket(variant, mac, next)], cyclesPower: false };
  }
  if (next.mode === "hsi") {
    return { packets: [hsiPacket(variant, mac, next)], cyclesPower: false };
  }
  const scene = scenePacket(variant, mac, next.scene, sceneSettings(next));
  const entering = prev.mode !== "scene" || prev.scene !== next.scene;
  if (entering && sceneNeedsPowerCycle(variant)) {
    return { packets: [powerPacket(false), powerPacket(true), scene], cyclesPower: true };
  }
  return { packets: [scene], cyclesPower: false };
}
