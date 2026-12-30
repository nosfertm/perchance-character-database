const IMMERSION = {
  enabled: true,
  tickMs: 5000,
  refreshOnAiMessage: true,
  appendEnvToAi: true,
  envChance: 0.35,
  showWindowByDefault: true,
  intensity: 2, // 1 subtle, 2 vivid, 3 heavy
};

const state = {
  quiet: false,
  lastEnv: "",
  pressure: 0.35,
  heat: 0.55,
  soot: 0.50,
  stride: 0.60,
  rumble: 0.50,
};

function clamp01(x){ return Math.max(0, Math.min(1, x)); }
function pick(arr){ return arr[Math.floor(Math.random() * arr.length)]; }
function chance(p){ return Math.random() < p; }
function normalizeText(s) {
  return (s || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function meterBar(label, v){
  const n = Math.round(v * 12);
  const bar = "█".repeat(n) + "░".repeat(12 - n);
  return `${label.padEnd(9)} ${bar} ${Math.round(v*100)}%`;
}

function updateWorldFromMessage(message) {
  const txt = normalizeText(message.content);
  if(!txt) return;

  const heatUp = ["furnace","boiler","steam","scald","burn","hot","core","drive","pressure"];
  const calmDown = ["breathe","steady","stable","quiet","listen","count","slow"];
  const danger = ["phalanx","overseer","baton","collar","writ","raid","order","threat","arrest"];
  const work = ["gauge","valve","piston","intake","line","port","wrench","ledger","inventory","tune"];
  const sootUp = ["ash","soot","pit","gruel","ashbread","mold","rust","gutter","slum","unclaimed"];
  const strideUp = ["stride","step","walk","catwalk","cross","count","beat","rhythm"];

  const hits = (list) => list.some(w => txt.includes(w));

  if(hits(heatUp))  { state.heat += 0.08; state.pressure += 0.06; state.rumble += 0.05; }
  if(hits(calmDown)){ state.heat -= 0.05; state.pressure -= 0.06; state.rumble -= 0.04; state.soot -= 0.02; }
  if(hits(danger))  { state.pressure += 0.08; state.rumble += 0.06; }
  if(hits(work))    { state.stride += 0.05; state.pressure -= 0.02; }
  if(hits(sootUp))  { state.soot += 0.06; state.heat += 0.02; }
  if(hits(strideUp)){ state.stride += 0.06; }

  // gentle drift
  state.heat = clamp01(state.heat * 0.99 + 0.005);
  state.pressure = clamp01(state.pressure * 0.99 + 0.003);
  state.soot = clamp01(state.soot * 0.995 + 0.002);
  state.stride = clamp01(state.stride * 0.995 + 0.002);
  state.rumble = clamp01(state.rumble * 0.995 + 0.002);
}

function buildEnvLine() {
  const subtle = [
    "Steam breathes through seams that never fully seal.",
    "The deck answers with a soft, patient tremor.",
    "Oil-sweet air clings to iron and throat alike.",
    "Somewhere below, a valve ticks like a nervous tongue.",
    "Light stutters against soot as the city keeps its count.",
  ];
  const vivid = [
    "Heat rolls in low sheets; Halion’s bones hum underfoot.",
    "Soot drifts like black snow through a shaft of furnace-light.",
    "A piston’s off-beat returns—one wrong note swallowed by the stride.",
    "Condensation runs metallic along a pipe, tasting of old coins.",
    "Far down the run, iron complains; the sound travels like rumor.",
  ];
  const heavy = [
    "Pressure thickens until every breath feels borrowed from the machine.",
    "The city’s heartbeat hammers—one, two, three—then a pause that isn’t mercy.",
    "Somewhere in the ribs, something settles that shouldn’t have moved at all.",
    "Heat gnaws paint from iron; the stink of scorched oil rides the air.",
    "Halion lurches, then corrects—like a giant refusing to fall in public.",
  ];

  let pool = IMMERSION.intensity === 1 ? subtle
           : IMMERSION.intensity === 2 ? subtle.concat(vivid)
           : vivid.concat(heavy);

  if(state.pressure > 0.65) pool = pool.concat([
    "The needles don’t lie—men do.",
    "A thin whine rides the hum, sharp enough to set teeth on edge.",
  ]);
  if(state.heat > 0.70) pool = pool.concat([
    "The air turns syrup-thick; old burns remember.",
    "Steam kisses iron and hisses back like an insult.",
  ]);
  if(state.soot > 0.70) pool = pool.concat([
    "Soot coats the tongue; even words taste like ashbread.",
    "Black grit gathers in the creases of every joint and thought.",
  ]);
  if(state.stride > 0.70) pool = pool.concat([
    "The stride finds its rhythm; the deck stops arguing for a moment.",
    "Footfall becomes law again—steady enough to believe in.",
  ]);

  let line = pick(pool);
  if(line === state.lastEnv) line = pick(pool);
  state.lastEnv = line;
  return line;
}

window.ocSend = function(text) {
  try {
    oc.thread.messages.push({author:"user", content: String(text)});
  } catch (e) {
    console.error("ocSend failed:", e);
  }
};

function renderWindow() {
  const env = buildEnvLine();
  const hint = state.quiet
    ? "Quiet mode: ON  (use /quiet off)"
    : "Commands: /sense  |  /quiet on  |  /quiet off";

  const meters = [
    meterBar("PRESSURE", state.pressure),
    meterBar("HEAT", state.heat),
    meterBar("SOOT", state.soot),
    meterBar("STRIDE", state.stride),
    meterBar("RUMBLE", state.rumble),
  ].join("\n");

  document.body.innerHTML = `
    <style>
      /* WINDOW BACKGROUND (not the card) */
      body {
        margin: 0;
        background: #000; /* <- black window */
        color: #fff;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
      }
      .wrap { padding: 12px; }
      .card {
        border: 1px solid rgba(255,255,255,0.16);
        border-radius: 10px;
        padding: 10px 12px;
        background: rgba(0,0,0,0.55);
        box-shadow: 0 10px 30px rgba(0,0,0,0.35);
      }
      .title { font-weight: 700; letter-spacing: 0.08em; font-size: 12px; opacity: 0.9; }
      .env { margin-top: 8px; font-size: 12px; line-height: 1.35; opacity: 0.95; }
      .meters { margin-top: 10px; font-size: 11px; opacity: 0.9; white-space: pre; }
      .hint { margin-top: 10px; font-size: 10px; opacity: 0.75; }
      .btnrow { margin-top: 10px; display: flex; gap: 8px; flex-wrap: wrap; }
      button {
        cursor: pointer;
        border: 1px solid rgba(255,255,255,0.18);
        background: rgba(255,255,255,0.06);
        color: rgba(255,255,255,0.92);
        border-radius: 8px;
        padding: 6px 8px;
        font-size: 10px;
      }
      button:hover { background: rgba(255,255,255,0.12); }
    </style>

    <div class="wrap">
      <div class="card">
        <div class="title">HALION — LOCAL CONDITIONS</div>
        <div class="env">${env}</div>
        <div class="meters">${meters}</div>
        <div class="hint">${hint}</div>

        <div class="btnrow">
          <button onclick="window.ocSend('/sense')">/sense</button>
          <button onclick="window.ocSend('Count the beat. Where is it wrong?')">Ask: count beat</button>
          <button onclick="window.ocSend('Show me the gauge. Slowly.')">Ask: show gauge</button>
          <button onclick="window.ocSend('We move. Quietly.')">Say: move quietly</button>
          <button onclick="window.ocSend('/quiet on')">quiet on</button>
          <button onclick="window.ocSend('/quiet off')">quiet off</button>
        </div>
      </div>
    </div>
  `;
}

function handleCommands(m) {
  const txt = normalizeText(m.content);

  if(m.author === "user" && txt === "/sense") {
    oc.thread.messages.pop();
    const report =
      `You take stock of the air and iron.\n\n` +
      `${meterBar("PRESSURE", state.pressure)}\n` +
      `${meterBar("HEAT", state.heat)}\n` +
      `${meterBar("SOOT", state.soot)}\n` +
      `${meterBar("STRIDE", state.stride)}\n` +
      `${meterBar("RUMBLE", state.rumble)}\n\n` +
      `• ${buildEnvLine()}`;
    oc.thread.messages.push({author:"user", content: report});
    return true;
  }

  if(m.author === "user" && txt.startsWith("/quiet ")) {
    oc.thread.messages.pop();
    const mode = txt.replace("/quiet ","").trim();
    if(mode === "on") state.quiet = true;
    if(mode === "off") state.quiet = false;
    oc.thread.messages.push({author:"user", content: `Quiet mode: ${state.quiet ? "ON" : "OFF"}.`});
    return true;
  }

  return false;
}

function installEnvAppend() {
  oc.messageRenderingPipeline.push(function({message, reader}) {
    if(!IMMERSION.appendEnvToAi) return;
    if(state.quiet) return;
    if(reader !== "user") return;
    if(message.author !== "ai") return;
    if(!chance(IMMERSION.envChance)) return;

    const env = buildEnvLine();
    message.content += `\n\n<small style="opacity:0.75">— ${env}</small>`;
  });
}

function startImmersion() {
  if(!IMMERSION.enabled) return;

  renderWindow();
  if(IMMERSION.showWindowByDefault) oc.window.show();

  setInterval(() => {
    if(!IMMERSION.enabled) return;

    // slight life drift
    state.pressure = clamp01(state.pressure * 0.996 + (Math.random()*0.004));
    state.heat     = clamp01(state.heat     * 0.996 + (Math.random()*0.004));
    state.soot     = clamp01(state.soot     * 0.997 + (Math.random()*0.003));
    state.stride   = clamp01(state.stride   * 0.997 + (Math.random()*0.003));
    state.rumble   = clamp01(state.rumble   * 0.997 + (Math.random()*0.003));

    if(chance(0.08)) state.pressure = clamp01(state.pressure + (Math.random()*0.06 - 0.02));
    if(chance(0.06)) state.heat     = clamp01(state.heat     + (Math.random()*0.06 - 0.02));
    if(chance(0.05)) state.stride   = clamp01(state.stride   + (Math.random()*0.06 - 0.03));

    renderWindow();
  }, IMMERSION.tickMs);

  oc.thread.on("MessageAdded", function({message}) {
    if(handleCommands(message)) {
      renderWindow();
      return;
    }
    updateWorldFromMessage(message);

    if(IMMERSION.refreshOnAiMessage && message.author === "ai") {
      renderWindow();
    }
  });

  installEnvAppend();
}

startImmersion();
