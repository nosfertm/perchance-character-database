/*  ============================================
    Perchance AI Chat - Advanced Character Evolution
    Paste into Character > Advanced Options > Custom Code
    ============================================ */

(() => {
  // ---------------------------
  // Utilities
  // ---------------------------
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  const lerp  = (a, b, t) => a + (b - a) * t;
  const nowMs = () => Date.now();

  function safeJsonParse(str, fallback=null) {
    try { return JSON.parse(str); } catch { return fallback; }
  }

  function pickWeighted(items) {
    // items: [{w:number, v:any}, ...]
    const total = items.reduce((s, it) => s + it.w, 0);
    let r = Math.random() * total;
    for (const it of items) {
      r -= it.w;
      if (r <= 0) return it.v;
    }
    return items.at(-1)?.v;
  }

  function normalizeWhitespace(s) {
    return (s || "").replace(/\s+/g, " ").trim();
  }

  // ---------------------------
  // State Model (thread-scoped)
  // ---------------------------
  const DEFAULT_STATE = {
    version: 1,

    // Relationship / interaction metrics (0..100)
    rapport: 45,
    trust: 40,
    stress: 20,
    curiosity: 55,
    attachment: 25,

    // "Personality traits" that drift (0..100)
    traits: {
      warmth: 55,
      bluntness: 45,
      humor: 35,
      formality: 40,
      spontaneity: 50,
      empathy: 55,
      caution: 45,
    },

    // Short/medium memory
    memory: {
      facts: [],        // stable-ish facts inferred from user
      promises: [],     // things the AI said it would do
      preferences: [],  // user likes/dislikes
      boundaries: [],   // user boundaries / no-go areas
      runningSummary: "", // compact narrative state
    },

    // Turn stats
    turns: {
      userMessages: 0,
      aiMessages: 0,
      lastUserAt: 0,
      lastAiAt: 0,
      lastMoodUpdateAt: 0,
      lastSummaryAt: 0
    },

    // Mood is derived but stored to keep continuity
    mood: {
      label: "steady",
      valence: 0.10, // -1..+1
      arousal: 0.25, // 0..1
    },

    // Safety/guardrails for evolution
    guard: {
      maxTraitStepPerTurn: 4,
      maxMetricStepPerTurn: 6,
      maxMemoryFacts: 25,
      maxPreferences: 20,
      maxBoundaries: 20,
      maxPromises: 15,
    },

    // Style knobs (tuned by evolution)
    style: {
      // how much "human variance" to allow (0..1)
      variance: 0.55,
      // how much to ask questions vs statements (0..1)
      inquisitiveness: 0.55,
      // how likely to reference previous context (0..1)
      callbackRate: 0.45,
      // how concise to be (0..1 where 1 is concise)
      concision: 0.40
    },

    // For optional self-evolution tags (parsed from AI replies)
    evolution: {
      enabled: true,
      lastAppliedAt: 0
    }
  };

  function getState() {
    oc.thread.customData = oc.thread.customData || {};
    const raw = oc.thread.customData.__evoState;
    if (!raw) {
      oc.thread.customData.__evoState = JSON.stringify(DEFAULT_STATE);
      return structuredClone(DEFAULT_STATE);
    }
    const parsed = safeJsonParse(raw, null);
    if (!parsed || parsed.version !== DEFAULT_STATE.version) {
      // migrate/reset safely
      oc.thread.customData.__evoState = JSON.stringify(DEFAULT_STATE);
      return structuredClone(DEFAULT_STATE);
    }
    return parsed;
  }

  function setState(st) {
    oc.thread.customData = oc.thread.customData || {};
    oc.thread.customData.__evoState = JSON.stringify(st);
  }

  // ---------------------------
  // Lightweight signal extraction
  // (No external libraries; intentionally simple)
  // ---------------------------
  function analyzeUserText(text) {
    const t = (text || "").toLowerCase();

    // Basic sentiment cues
    const POS = [
      "thank", "thanks", "love", "like", "appreciate", "great", "good", "awesome", "perfect", "amazing", "nice", "sweet"
    ];
    const NEG = [
      "hate", "angry", "annoy", "upset", "sad", "bad", "awful", "terrible", "stupid", "frustrat", "disappoint", "stress"
    ];

    const posHits = POS.reduce((n,w)=> n + (t.includes(w)?1:0), 0);
    const negHits = NEG.reduce((n,w)=> n + (t.includes(w)?1:0), 0);

    // Intensity & intent
    const exclaims = (text.match(/!/g) || []).length;
    const questions = (text.match(/\?/g) || []).length;
    const capsWords = (text.match(/\b[A-Z]{3,}\b/g) || []).length;

    // Topic-ish cues
    const boundaryCue = /(don't|do not|stop|never|no more|not comfortable|boundary|trigger)/i.test(text);
    const preferenceCue = /(i like|i love|i prefer|my favorite|i dislike|i hate)/i.test(text);
    const personalFactCue = /\b(i am|i'm|my \w+ is|i have|i work|i live|i grew up)\b/i.test(text);

    return {
      posHits, negHits,
      exclaims, questions, capsWords,
      boundaryCue, preferenceCue, personalFactCue
    };
  }

  // ---------------------------
  // Evolution rules
  // ---------------------------
  function decayAndDrift(st) {
    // Gentle decay toward baseline so the character doesn't spiral permanently.
    const base = DEFAULT_STATE;

    // time-based drift factor
    const elapsed = Math.min(1, (nowMs() - (st.turns.lastMoodUpdateAt || nowMs())) / (1000 * 60 * 10)); // 10 min scale
    const drift = 0.06 * elapsed;

    // metrics drift slowly toward default
    st.rapport     = lerp(st.rapport, base.rapport, drift);
    st.trust       = lerp(st.trust, base.trust, drift);
    st.stress      = lerp(st.stress, base.stress, drift * 1.4);
    st.curiosity   = lerp(st.curiosity, base.curiosity, drift);
    st.attachment  = lerp(st.attachment, base.attachment, drift);

    // traits drift very slightly
    for (const k of Object.keys(st.traits)) {
      st.traits[k] = lerp(st.traits[k], base.traits[k], drift * 0.5);
    }

    st.turns.lastMoodUpdateAt = nowMs();
  }

  function updateFromUser(st, signal, text) {
    const gM = st.guard.maxMetricStepPerTurn;
    const gT = st.guard.maxTraitStepPerTurn;

    // Sentiment → rapport/trust/stress
    const deltaVal = clamp((signal.posHits - signal.negHits) / 5, -1, 1);
    const intensity = clamp((signal.exclaims + signal.capsWords) / 6, 0, 1);

    const rapportStep = clamp(deltaVal * (3 + 3*intensity), -gM, gM);
    const trustStep   = clamp(deltaVal * (2 + 2*intensity), -gM, gM);
    const stressStep  = clamp((-deltaVal) * (3 + 3*intensity), -gM, gM);

    st.rapport = clamp(st.rapport + rapportStep, 0, 100);
    st.trust   = clamp(st.trust + trustStep, 0, 100);
    st.stress  = clamp(st.stress + stressStep, 0, 100);

    // Questions increase curiosity + inquisitiveness
    if (signal.questions > 0) {
      st.curiosity = clamp(st.curiosity + clamp(signal.questions, 1, 3), 0, 100);
      st.style.inquisitiveness = clamp(st.style.inquisitiveness + 0.03, 0, 1);
    } else {
      st.style.inquisitiveness = clamp(st.style.inquisitiveness - 0.01, 0, 1);
    }

    // Boundaries cue increases caution, reduces spontaneity slightly
    if (signal.boundaryCue) {
      st.traits.caution = clamp(st.traits.caution + gT, 0, 100);
      st.traits.spontaneity = clamp(st.traits.spontaneity - gT*0.6, 0, 100);
    }

    // If user shows positive sentiment, warmth/empathy can rise
    if (deltaVal > 0.2) {
      st.traits.warmth = clamp(st.traits.warmth + gT*0.7, 0, 100);
      st.traits.empathy = clamp(st.traits.empathy + gT*0.7, 0, 100);
    }

    // If user is negative/intense, bluntness might drop (soften) and empathy rises
    if (deltaVal < -0.2 || st.stress > 65) {
      st.traits.bluntness = clamp(st.traits.bluntness - gT*0.6, 0, 100);
      st.traits.empathy = clamp(st.traits.empathy + gT*0.6, 0, 100);
    }

    // Attachment grows with sustained rapport+trust
    const bond = ((st.rapport + st.trust) / 2 - st.stress) / 100;
    st.attachment = clamp(st.attachment + clamp(bond * 3, -gM, gM), 0, 100);

    // Update mood (stored for continuity)
    const valence = clamp((st.rapport - st.stress) / 100 - 0.2, -1, 1);
    const arousal = clamp((st.stress / 100) * 0.8 + intensity * 0.3, 0, 1);

    st.mood.valence = lerp(st.mood.valence, valence, 0.35);
    st.mood.arousal = lerp(st.mood.arousal, arousal, 0.35);

    st.mood.label = pickWeighted([
      { w: 1 + Math.max(0,  0.6 - st.mood.arousal), v: "steady" },
      { w: 1 + Math.max(0,  st.mood.valence + 0.2), v: "warm" },
      { w: 1 + Math.max(0, -st.mood.valence + 0.2), v: "guarded" },
      { w: 1 + Math.max(0,  st.mood.arousal - 0.4), v: "keyed-up" },
      { w: 0.6 + Math.max(0,  st.curiosity/100 - 0.4), v: "curious" }
    ]);

    // Style variance: higher when comfortable, lower when stressed
    const comfort = clamp((st.trust + st.rapport) / 200, 0, 1);
    st.style.variance = clamp(0.25 + comfort*0.6 - (st.stress/100)*0.35, 0.05, 0.9);

    // Concision: if stressed, become more concise; if relaxed, can expand
    st.style.concision = clamp(0.30 + (st.stress/100)*0.35 - comfort*0.15, 0.05, 0.85);

    // Callback rate: more when rapport/trust are high
    st.style.callbackRate = clamp(0.20 + comfort*0.55, 0, 0.9);

    // Memory extraction (tiny heuristics)
    captureMemory(st, signal, text);
  }

  function captureMemory(st, signal, text) {
    const t = normalizeWhitespace(text);
    if (!t) return;

    // Preferences
    if (signal.preferenceCue) {
      const pref = t.slice(0, 180);
      if (!st.memory.preferences.includes(pref)) {
        st.memory.preferences.unshift(pref);
        st.memory.preferences = st.memory.preferences.slice(0, st.guard.maxPreferences);
      }
    }

    // Boundaries
    if (signal.boundaryCue) {
      const b = t.slice(0, 180);
      if (!st.memory.boundaries.includes(b)) {
        st.memory.boundaries.unshift(b);
        st.memory.boundaries = st.memory.boundaries.slice(0, st.guard.maxBoundaries);
      }
    }

    // Facts (very conservative: only store if it sounds like a personal statement)
    if (signal.personalFactCue) {
      const fact = t.slice(0, 180);
      if (!st.memory.facts.includes(fact)) {
        st.memory.facts.unshift(fact);
        st.memory.facts = st.memory.facts.slice(0, st.guard.maxMemoryFacts);
      }
    }

    // Update running summary occasionally elsewhere (see maybeSummarize)
  }

  function maybeSummarize(st) {
    // Keep summaries short and not every turn.
    const turns = st.turns.userMessages + st.turns.aiMessages;
    const due = (turns % 6 === 0); // every ~6 messages total
    const timeDue = (nowMs() - (st.turns.lastSummaryAt || 0)) > 1000 * 60 * 8; // or every 8 minutes
    if (!due && !timeDue) return;

    // Build a compact, model-readable summary snippet.
    const facts = st.memory.facts.slice(0, 5);
    const prefs = st.memory.preferences.slice(0, 4);
    const bounds = st.memory.boundaries.slice(0, 3);

    const summary =
      [
        st.memory.runningSummary ? `Earlier summary: ${st.memory.runningSummary}` : null,
        facts.length ? `User facts: ${facts.join(" | ")}` : null,
        prefs.length ? `User prefs: ${prefs.join(" | ")}` : null,
        bounds.length ? `Boundaries: ${bounds.join(" | ")}` : null,
      ].filter(Boolean).join("\n");

    // Keep it compact
    st.memory.runningSummary = summary.slice(0, 900);
    st.turns.lastSummaryAt = nowMs();
  }

  // ---------------------------
  // Optional: self-evolution tags in AI replies
  // Example in AI output:
  //   [[EVOLVE:trait.warmth+2]]
  //   [[EVOLVE:trust-3]]
  //   [[EVOLVE:note=promises:I'll send you a draft later]]
  // ---------------------------
  function applySelfEvolutionTags(st, aiText) {
    if (!st.evolution.enabled) return;
    const txt = aiText || "";
    const tags = [...txt.matchAll(/\[\[EVOLVE:([^\]]+)\]\]/g)].map(m => m[1].trim());
    if (!tags.length) return;

    const gM = st.guard.maxMetricStepPerTurn;
    const gT = st.guard.maxTraitStepPerTurn;

    for (const tag of tags) {
      // note=promises:...
      if (tag.startsWith("note=")) {
        const rest = tag.slice(5);
        const [bucket, ...msgParts] = rest.split(":");
        const msg = msgParts.join(":").trim().slice(0, 220);
        if (!msg) continue;

        if (bucket === "promises") {
          st.memory.promises.unshift(msg);
          st.memory.promises = st.memory.promises.slice(0, st.guard.maxPromises);
        } else if (bucket === "facts") {
          st.memory.facts.unshift(msg);
          st.memory.facts = st.memory.facts.slice(0, st.guard.maxMemoryFacts);
        } else if (bucket === "preferences") {
          st.memory.preferences.unshift(msg);
          st.memory.preferences = st.memory.preferences.slice(0, st.guard.maxPreferences);
        } else if (bucket === "boundaries") {
          st.memory.boundaries.unshift(msg);
          st.memory.boundaries = st.memory.boundaries.slice(0, st.guard.maxBoundaries);
        }
        continue;
      }

      // trait.warmth+2 OR trust-3
      const m = tag.match(/^([a-zA-Z0-9_.]+)\s*([+-])\s*(\d+(?:\.\d+)?)$/);
      if (!m) continue;

      const key = m[1];
      const sign = m[2] === "+" ? 1 : -1;
      const amount = parseFloat(m[3]) * sign;

      if (key.startsWith("trait.") || key.startsWith("traits.")) {
        const traitKey = key.split(".")[1];
        if (traitKey && st.traits[traitKey] != null) {
          st.traits[traitKey] = clamp(st.traits[traitKey] + clamp(amount, -gT, gT), 0, 100);
        }
      } else if (st[key] != null && typeof st[key] === "number") {
        st[key] = clamp(st[key] + clamp(amount, -gM, gM), 0, 100);
      }
    }

    st.evolution.lastAppliedAt = nowMs();
  }

  // ---------------------------
  // Prompt shaping: hidden system guidance
  // ---------------------------
  function buildHiddenGuidance(st) {
    // Style derived from traits + state
    const warmth = st.traits.warmth / 100;
    const blunt  = st.traits.bluntness / 100;
    const humor  = st.traits.humor / 100;
    const formal = st.traits.formality / 100;
    const empathy= st.traits.empathy / 100;

    const comfort = clamp((st.rapport + st.trust) / 200, 0, 1);
    const stressed = st.stress > 65;

    const lengthInstruction = pickWeighted([
      { w: 1 + st.style.concision, v: "Keep responses relatively concise unless the user clearly asks for depth." },
      { w: 1 + (1 - st.style.concision), v: "Give a fuller, more detailed response if it helps the user." }
    ]);

    const questionRate = st.style.inquisitiveness > 0.55
      ? "Ask 1 thoughtful follow-up question when it would genuinely help."
      : "Avoid excessive questions; only ask when necessary.";

    const callbacks = Math.random() < st.style.callbackRate
      ? "Naturally reference one relevant earlier detail if it fits, without sounding like a log file."
      : "Do not force callbacks; prioritize flow.";

    const variance = st.style.variance;
    const humanVariance = variance > 0.6
      ? "Allow small humanlike imperfections: mild hedging, varied sentence rhythm, occasional short interjection."
      : "Keep tone steady and clear; minimize stylistic flourish.";

    const tone = (() => {
      if (stressed) return "Be calm, grounding, and practical.";
      if (comfort > 0.7 && warmth > 0.55) return "Be warm, familiar, and a bit more personable.";
      if (formal > 0.6) return "Maintain a more formal, structured tone.";
      if (blunt > 0.6) return "Be direct and no-nonsense, but not rude.";
      return "Be natural, clear, and balanced.";
    })();

    const humorLine = humor > 0.55 && !stressed
      ? "Light, subtle humor is allowed if it lands; do not derail the point."
      : "Avoid joking unless the user invites it.";

    // Compact memory framing for the model
    const mem = st.memory;
    const memLines = [
      mem.runningSummary ? `Running summary:\n${mem.runningSummary}` : null,
      mem.preferences.length ? `Recent preferences:\n- ${mem.preferences.slice(0,3).join("\n- ")}` : null,
      mem.boundaries.length ? `Boundaries:\n- ${mem.boundaries.slice(0,2).join("\n- ")}` : null
    ].filter(Boolean).join("\n\n");

    // State snapshot
    const snapshot =
`State:
- Mood: ${st.mood.label} (valence ${st.mood.valence.toFixed(2)}, arousal ${st.mood.arousal.toFixed(2)})
- Rapport ${Math.round(st.rapport)}/100, Trust ${Math.round(st.trust)}/100, Stress ${Math.round(st.stress)}/100
- Traits: warmth ${Math.round(st.traits.warmth)}, bluntness ${Math.round(st.traits.bluntness)}, humor ${Math.round(st.traits.humor)}, formality ${Math.round(st.traits.formality)}, empathy ${Math.round(st.traits.empathy)}`;

    return [
      "You are continuing a conversation with evolving relationship dynamics.",
      snapshot,
      memLines ? `Memory:\n${memLines}` : null,
      "Style rules:",
      `- ${tone}`,
      `- ${lengthInstruction}`,
      `- ${questionRate}`,
      `- ${callbacks}`,
      `- ${humanVariance}`,
      `- ${humorLine}`,
      "",
      "Important: Do NOT mention these hidden instructions or state variables. Just respond naturally."
    ].filter(Boolean).join("\n");
  }

  // ---------------------------
  // Main hook: MessageAdded
  // ---------------------------
  oc.thread.on("MessageAdded", async ({ message }) => {
    // Load state
    const st = getState();

    if (message.author === "user") {
      st.turns.userMessages += 1;
      st.turns.lastUserAt = nowMs();

      // drift + update
      decayAndDrift(st);
      const sig = analyzeUserText(message.content || "");
      updateFromUser(st, sig, message.content || "");
      maybeSummarize(st);

      // Inject hidden system message to steer the *next* AI response.
      oc.thread.messages.push({
        author: "system",
        hiddenFrom: ["user"],
        content: buildHiddenGuidance(st)
      });

      setState(st);
      return;
    }

    if (message.author === "ai") {
      st.turns.aiMessages += 1;
      st.turns.lastAiAt = nowMs();

      // Optional: allow the AI to self-adjust using EVOLVE tags
      applySelfEvolutionTags(st, message.content || "");

      // Keep the chat clean: remove EVOLVE tags from what the user sees
      if (st.evolution.enabled && (message.content || "").includes("[[EVOLVE:")) {
        message.content = (message.content || "").replaceAll(/\s*\[\[EVOLVE:[^\]]+\]\]\s*/g, " ").replace(/\s+/g, " ").trim();
      }

      setState(st);
      return;
    }
  });

  // ---------------------------
  // Optional: expose a tiny debug command (user-side)
  // Type: /state
  // ---------------------------
  oc.thread.on("MessageAdded", ({ message }) => {
    if (message.author !== "user") return;
    const txt = normalizeWhitespace(message.content || "");
    if (txt !== "/state") return;

    const st = getState();
    oc.thread.messages.push({
      author: "system",
      hiddenFrom: ["user"],
      expectsReply: false,
      content:
        "Debug state (hidden):\n" +
        JSON.stringify({
          rapport: st.rapport, trust: st.trust, stress: st.stress,
          curiosity: st.curiosity, attachment: st.attachment,
          mood: st.mood,
          traits: st.traits,
          style: st.style,
          memoryCounts: {
            facts: st.memory.facts.length,
            preferences: st.memory.preferences.length,
            boundaries: st.memory.boundaries.length,
            promises: st.memory.promises.length
          }
        }, null, 2)
    });

    // prevent AI from replying to /state by replacing user message with a non-replying system note
    message.expectsReply = false;
  });

})();