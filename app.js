/** Tela do painel: liga os controles ao estado e à luz. */
import { createAwake } from "./awake.js";
import { CHOOSE_HINT, LightError, UNSUPPORTED_HINT, createLink } from "./ble.js";
import { createKeeper } from "./keeper.js";
import { toAction } from "./midi.js";
import { createMixer } from "./mixer.js";
import { ProtocolError, SCENE_LIST, checkVariant, normalizeMac, parseMac, powerPacket } from "./protocol.js";
import { pickUi, restore, serialize } from "./saved.js";
import { DEFAULT_STATE, nextState, packetsFor } from "./state.js";

const STORE_KEY = "sl90-painel-v1";
const PERSIST_DELAY_MS = 300;
const HELD_HINT = "A luz está fora do ar. O ajuste segue assim que ela voltar.";
const MODE_LABELS = { cct: "Branco", hsi: "Cor", scene: "Efeito" };
const SLIDER_UNITS = { brightness: "%", kelvin: "K", hue: "°", sat: "%", speed: "" };

const $ = (id) => document.getElementById(id);
const sliders = Object.fromEntries(Object.keys(SLIDER_UNITS).map((key) => [key, $(key)]));
const tabs = [...document.querySelectorAll('[role="tab"]')];
const chips = [...document.querySelectorAll(".chip")];
const swatches = [...document.querySelectorAll(".swatch")];

const saved = restore(readStore());
let settings = saved.settings; // protocolo e endereço (sempre substituído, nunca alterado)
let ui = saved.ui; // o que os controles mostram
let sent = Object.freeze({ ...DEFAULT_STATE, ...saved.ui }); // último estado que chegou à luz
let lightKnown = false; // false até um envio dar certo: a luz pode estar em outro modo
let sending = false;
let pending = false;
let busyActions = 0;
let held = false; // há um ajuste esperando a luz voltar
let renderQueued = false;
let persistTimer = null;

const link = createLink({ bluetooth: navigator.bluetooth, onChange: handleLinkChange });
const mixer = createMixer({ bluetooth: navigator.bluetooth, onMessage: handleMidi, onChange: handleMixerChange });
const linkKeeper = createKeeper({ target: link, reconnect: reachLight });
const mixerKeeper = createKeeper({ target: mixer, reconnect: mixer.connect });
// Com a tela apagada a página para e o mixer deixa de responder.
const awake = createAwake({
  wakeLock: navigator.wakeLock,
  isNeeded: () => mixer.connected && document.visibilityState === "visible",
});

function readStore() {
  try {
    return localStorage.getItem(STORE_KEY);
  } catch {
    return null; // navegação privada sem armazenamento: o painel funciona, só não lembra
  }
}

/** Um fader em movimento muda dezenas de vezes por segundo: salva só quando ele assenta. */
function persistSoon() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persist, PERSIST_DELAY_MS);
}

function persist() {
  clearTimeout(persistTimer);
  try {
    localStorage.setItem(STORE_KEY, serialize(settings, ui));
  } catch {
    setStatus("Este navegador não deixou salvar os ajustes; eles valem só até fechar a página.");
  }
}

function setStatus(message) {
  $("status").textContent = message;
}

/** Erros nossos já vêm com texto para a tela; o resto é defeito e aparece como tal. */
function describe(error) {
  if (error instanceof LightError || error instanceof ProtocolError) return error.message;
  return `Erro inesperado: ${error instanceof Error ? error.message : String(error)}`;
}

function kelvinToCss(kelvin) {
  const t = kelvin / 100;
  const clamp = (value) => Math.round(Math.min(255, Math.max(0, value)));
  const red = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const green = t <= 66
    ? 99.4708025861 * Math.log(t) - 161.1195681661
    : 288.1221695283 * (t - 60) ** -0.0755148492;
  const blue = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return `rgb(${clamp(red)} ${clamp(green)} ${clamp(blue)})`;
}

const hueToCss = (hue, sat = 100) => `hsl(${hue} ${sat}% ${100 - sat / 2}%)`;

const sceneName = (id) => SCENE_LIST.find((item) => item.id === id)?.name ?? `Efeito ${id}`;

/** Sem conexão não dá para afirmar nada sobre a luz: nem energia, nem modo. */
function handleLinkChange() {
  if (!link.connected) {
    sent = Object.freeze({ ...sent, power: null });
    lightKnown = false;
  }
  if (!link.chosen) held = false;
  linkKeeper.check();
  render();
}

function handleMixerChange() {
  mixerKeeper.check();
  awake.update();
  render();
}

function handleMidi(message) {
  const action = toAction(message);
  if (action === null) return;
  if (action.type === "patch") change(action.patch);
  else if (!$("power").disabled) runAction($("power"), () => setPower(action.on));
}

/** O que o botão de um aparelho faz agora. */
function linkVerb(target) {
  if (target.connected) return "Desconectar";
  return target.chosen ? "Parar de tentar" : "Conectar";
}

function renderMixer() {
  $("mixerLed").dataset.state = mixer.connected ? "on" : mixer.chosen ? "busy" : "idle";
  $("mixerText").textContent = mixer.connected
    ? `Mixer · ${mixer.name || "MIDI"}`
    : mixer.chosen ? "Mixer · tentando conectar" : "Sem mixer";
  $("mixerConnect").textContent = mixer.chosen ? linkVerb(mixer) : "Conectar mixer";
}

function renderLink() {
  renderMixer();
  $("linkLed").dataset.state = busyActions > 0 ? "busy" : link.connected ? "on" : "off";
  $("linkText").textContent = link.connected
    ? `Conectada · ${link.name || "luz Neewer"}`
    : link.chosen ? "Tentando reconectar" : "Sem conexão com a luz";
  $("connect").textContent = linkVerb(link);
  const isOn = sent.power === true;
  $("power").setAttribute("aria-pressed", String(isOn));
  $("powerLabel").textContent = isOn ? "Ligada" : sent.power === false ? "Desligada" : "Energia";
  $("variant").value = settings.variant;
  if (document.activeElement !== $("mac")) $("mac").value = settings.mac;
}

function renderControls() {
  for (const [key, input] of Object.entries(sliders)) {
    input.value = ui[key];
    $(`${key}Out`).textContent = `${ui[key]}${SLIDER_UNITS[key]}`;
  }
  sliders.sat.style.setProperty("--pure", hueToCss(ui.hue));

  for (const tab of tabs) {
    const selected = tab.dataset.mode === ui.mode;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $(tab.getAttribute("aria-controls")).hidden = !selected;
  }
  for (const chip of chips) chip.setAttribute("aria-pressed", String(Number(chip.dataset.kelvin) === ui.kelvin));
  for (const swatch of swatches) {
    swatch.setAttribute("aria-pressed", String(Number(swatch.dataset.hue) === ui.hue && ui.sat === 100));
  }
  for (const button of $("scenes").children) {
    const id = Number(button.dataset.scene);
    button.setAttribute("aria-pressed", String(ui.mode === "scene" && id === ui.scene));
    button.disabled = settings.variant === "legacy" && button.dataset.classic !== "true";
  }
}

function renderStage() {
  const isOff = sent.power === false;
  const lamp = $("lamp");
  lamp.style.setProperty("--lamp", ui.mode === "hsi" ? hueToCss(ui.hue, ui.sat) : kelvinToCss(ui.kelvin));
  lamp.style.setProperty("--level", isOff ? 0 : ui.brightness / 100);
  lamp.dataset.scene = String(ui.mode === "scene" && !isOff);

  const main = $("roMain");
  const texts = { cct: `${ui.kelvin}K`, hsi: `H${ui.hue}° S${ui.sat}`, scene: sceneName(ui.scene) };
  main.textContent = texts[ui.mode];
  main.dataset.long = String(ui.mode === "scene");
  $("roMode").textContent = isOff ? `${MODE_LABELS[ui.mode]} · desligada` : MODE_LABELS[ui.mode];
  $("roLevel").textContent = `${ui.brightness}%`;
  $("readout").dataset.off = String(isOff);
}

/** Junta várias mudanças do mesmo quadro num desenho só. */
function renderSoon() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

function render() {
  renderLink();
  renderControls();
  renderStage();
}

/** Só o protocolo Infinity leva o endereço dentro do pacote. */
const macBytes = () => (settings.variant === "infinity" && settings.mac !== "" ? parseMac(settings.mac) : []);

async function sendCurrent() {
  const next = nextState(sent, ui);
  // Sem saber o modo da luz, um efeito é sempre tratado como entrada nova.
  const prev = lightKnown ? sent : { ...sent, scene: null };
  const plan = packetsFor(prev, next, settings.variant, macBytes());
  try {
    await link.send(plan.packets);
  } catch (error) {
    // pode ter parado entre o desligar e o ligar
    if (plan.cyclesPower) sent = Object.freeze({ ...sent, power: null });
    throw error;
  }
  sent = Object.freeze({ ...next, power: plan.cyclesPower ? true : sent.power });
  lightKnown = true;
}

/** Envia o ajuste atual; se chegar outro durante o envio, manda só o mais recente. */
async function pushLight() {
  persistSoon();
  if (!link.chosen) {
    setStatus(CHOOSE_HINT);
    return;
  }
  if (!link.connected) {
    held = true;
    setStatus(HELD_HINT);
    linkKeeper.check();
    return;
  }
  if (sending) {
    pending = true;
    return;
  }
  sending = true;
  try {
    do {
      pending = false;
      await sendCurrent();
    } while (pending);
    setStatus("");
  } catch (error) {
    pending = false;
    setStatus(describe(error));
    // A luz não recebeu o ajuste: os controles voltam ao último estado enviado.
    // Erro de configuração (endereço faltando) não desfaz: corrigido, o ajuste segue.
    if (error instanceof LightError && link.connected) {
      ui = pickUi(sent);
      persist();
    } else if (error instanceof LightError) {
      held = link.chosen; // a conexão caiu: o ajuste espera por ela
      linkKeeper.check();
    }
  } finally {
    sending = false;
    render();
  }
}

function change(patch) {
  ui = Object.freeze({ ...ui, ...patch });
  renderSoon();
  pushLight();
}

/** Executa uma ação de botão; devolve true se deu certo. */
async function runAction(control, task) {
  control.disabled = true;
  busyActions += 1;
  renderLink();
  try {
    await task();
    setStatus("");
    return true;
  } catch (error) {
    setStatus(describe(error));
    return false;
  } finally {
    control.disabled = false;
    busyActions -= 1;
    render();
  }
}

async function reachLight() {
  await link.connect();
  sent = Object.freeze({ ...sent, power: await link.queryPower() });
  render();
  if (!held) return;
  held = false;
  await pushLight();
}

/** Se o aparelho não atender agora, o erro aparece e as tentativas continuam. */
async function keepTrying(task, keeper) {
  try {
    await task();
  } catch (error) {
    keeper.check();
    throw error;
  }
}

async function connect() {
  await link.choose(); // primeiro passo do toque: o navegador só abre a lista assim
  await keepTrying(reachLight, linkKeeper);
}

async function connectMixer() {
  await mixer.choose();
  await keepTrying(mixer.connect, mixerKeeper);
}

/** Na abertura, retoma os aparelhos que o navegador lembra, sem abrir a lista. */
async function resume() {
  try {
    const [hasLight, hasMixer] = await Promise.all([link.restore(), mixer.restore()]);
    render();
    await Promise.all([
      hasLight && keepTrying(reachLight, linkKeeper),
      hasMixer && keepTrying(mixer.connect, mixerKeeper),
    ]);
  } catch (error) {
    setStatus(describe(error));
  }
}

const togglePower = () => setPower(sent.power !== true);

async function setPower(on) {
  await link.send([powerPacket(on)]);
  const reported = await link.queryPower();
  sent = Object.freeze({ ...sent, power: reported ?? on });
}

function saveMac(input) {
  try {
    const mac = input.value.trim() === "" ? "" : normalizeMac(input.value);
    settings = Object.freeze({ ...settings, mac });
    input.value = mac;
    setStatus("");
    persist();
    if (link.chosen) pushLight(); // o ajuste que esperava pelo endereço segue agora
  } catch (error) {
    setStatus(describe(error));
  }
}

function buildScenes() {
  const fragment = document.createDocumentFragment();
  for (const scene of SCENE_LIST) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "scene";
    button.dataset.scene = String(scene.id);
    button.dataset.classic = String(scene.classic);
    const number = document.createElement("span");
    number.className = "scene-num";
    number.textContent = String(scene.id).padStart(2, "0");
    const name = document.createElement("span");
    name.textContent = scene.name;
    button.append(number, name);
    button.addEventListener("click", () => change({ mode: "scene", scene: scene.id }));
    fragment.append(button);
  }
  $("scenes").replaceChildren(fragment);
}

/** Setas, Home e End só movem o foco; Enter ou Espaço é que trocam o modo da luz. */
function moveTabFocus(event) {
  const current = tabs.indexOf(event.currentTarget);
  const targets = {
    ArrowRight: (current + 1) % tabs.length,
    ArrowLeft: (current - 1 + tabs.length) % tabs.length,
    Home: 0,
    End: tabs.length - 1,
  };
  if (!(event.key in targets)) return;
  event.preventDefault();
  tabs[targets[event.key]].focus();
}

function wire() {
  for (const [key, input] of Object.entries(sliders)) {
    input.addEventListener("input", () => change({ [key]: Number(input.value) }));
  }
  for (const tab of tabs) {
    tab.addEventListener("click", () => change({ mode: tab.dataset.mode }));
    tab.addEventListener("keydown", moveTabFocus);
  }
  for (const chip of chips) {
    chip.style.setProperty("--tone", kelvinToCss(Number(chip.dataset.kelvin)));
    chip.addEventListener("click", () => change({ mode: "cct", kelvin: Number(chip.dataset.kelvin) }));
  }
  for (const swatch of swatches) {
    swatch.style.setProperty("--tone", hueToCss(Number(swatch.dataset.hue)));
    swatch.addEventListener("click", () => change({ mode: "hsi", hue: Number(swatch.dataset.hue), sat: 100 }));
  }
  $("power").addEventListener("click", (event) => runAction(event.currentTarget, togglePower));
  $("connect").addEventListener("click", (event) => {
    runAction(event.currentTarget, link.chosen ? link.close : connect);
  });
  $("mixerConnect").addEventListener("click", (event) => {
    runAction(event.currentTarget, mixer.chosen ? mixer.close : connectMixer);
  });
  document.addEventListener("visibilitychange", () => awake.update());
  window.addEventListener("pagehide", persist);
  $("variant").addEventListener("change", (event) => {
    settings = Object.freeze({ ...settings, variant: checkVariant(event.currentTarget.value) });
    render();
    pushLight();
  });
  $("mac").addEventListener("change", (event) => saveMac(event.currentTarget));
}

function registerOffline() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("./sw.js").catch(() => {
    setStatus("Não deu para guardar o painel para uso sem internet; com internet ele funciona normalmente.");
  });
}

function start() {
  buildScenes();
  wire();
  render();
  if (!navigator.bluetooth) {
    $("connect").disabled = true;
    $("mixerConnect").disabled = true;
    setStatus(UNSUPPORTED_HINT);
  }
  resume();
  registerOffline();
}

start();
