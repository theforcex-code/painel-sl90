/** O que o painel guarda no aparelho entre uma abertura e outra. */
import { checkVariant, normalizeMac } from "./protocol.js";
import { DEFAULT_STATE, UI_FIELDS, nextState } from "./state.js";

export const DEFAULT_SETTINGS = Object.freeze({ variant: "infinity", mac: "" });

/** @param {typeof DEFAULT_STATE} state */
export const pickUi = (state) => Object.freeze(Object.fromEntries(UI_FIELDS.map((key) => [key, state[key]])));

const DEFAULTS = Object.freeze({ settings: DEFAULT_SETTINGS, ui: pickUi(DEFAULT_STATE) });

/**
 * Lê o texto salvo. Qualquer coisa estranha (texto corrompido, valores fora
 * da faixa) cai no padrão em vez de travar o painel.
 * @param {string | null} raw
 * @returns {{ settings: typeof DEFAULT_SETTINGS, ui: ReturnType<typeof pickUi> }}
 */
export function restore(raw) {
  if (typeof raw !== "string") return DEFAULTS;
  try {
    const data = JSON.parse(raw);
    const mac = data.settings.mac === "" ? "" : normalizeMac(data.settings.mac);
    const settings = Object.freeze({ variant: checkVariant(data.settings.variant), mac });
    return { settings, ui: pickUi(nextState(DEFAULT_STATE, pickUi(data.ui))) };
  } catch {
    return DEFAULTS; // salvo ilegível: recomeça do padrão, sem perder nada que importe
  }
}

/**
 * @param {typeof DEFAULT_SETTINGS} settings
 * @param {ReturnType<typeof pickUi>} ui
 */
export const serialize = (settings, ui) => JSON.stringify({ settings, ui });
