/* =========================
   MURDERMASTER: Waves + Inventory + Shop (NO POPUPS)
   Commands:
   /status
   /inv
   /loot
   /shop
   /buy <itemId>
   /equip <itemId>
   /use <itemId>
   /drop <itemId>
   /next
   ========================= */

(function () {
  // --- Utilities ---
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  const now = () => Date.now();

  // Best-effort "post a system/narrator style" message.
  // Perchance variants differ; this tries a few common patterns.
  function postSystem(text) {
    try {
      if (window.oc?.thread?.messages?.push) {
        oc.thread.messages.push({ author: "ai", name: "Narrator", content: text });
        return;
      }
    } catch (e) {}
    try {
      // Fallback: log (won't show in chat, but avoids hard crash)
      console.log(text);
    } catch (e) {}
  }

  function getState() {
    const cd = (window.oc?.character?.customData ??= {});
    if (!cd.mm_state) {
      cd.mm_state = {
        seed: Math.floor(Math.random() * 1e9),
        wave: 1,
        phase: "combat", // "combat" | "break"
        hp: 100,
        hpMax: 100,
        credits: 75,
        streak: 0,

        // Simple ammo model: per-weapon reserves.
        ammo: {
          "9mm": 45,
          "5.56": 0,
          "12g": 0,
          "battery": 0
        },

        equipped: {
          weapon: "shiv",
          armor: "none"
        },

        inventory: [
          { id: "shiv", name: "Shiv", type: "weapon", slot: "melee", desc: "Ugly, reliable close-range problem-solver.", value: 0 },
          { id: "ragband", name: "Rag Bandage", type: "consumable", desc: "+10 HP (slow).", value: 0, uses: 1 }
        ],

        // Loot table generated per wave
        lastLoot: [],

        // Shop rotates slightly per break
        shop: [],
        lastShopAt: 0
      };
    }
    return cd.mm_state;
  }

  function formatState(s) {
    const weap = s.equipped.weapon ?? "none";
    const arm = s.equipped.armor ?? "none";
    const ammoLines = Object.entries(s.ammo).map(([k,v]) => `- ${k}: ${v}`).join("\n");
    return (
`[MURDERMASTER HUD]
Wave: ${s.wave} | Phase: ${s.phase.toUpperCase()}
HP: ${s.hp}/${s.hpMax} | Credits: ${s.credits} | Streak: ${s.streak}

Equipped:
- Weapon: ${weap}
- Armor: ${arm}

Ammo:
${ammoLines}`
    );
  }

  function formatInv(s) {
    const items = s.inventory;
    if (!items.length) return "[INVENTORY]\n(empty)";
    const lines = items.map(it => {
      const eq =
        (it.id === s.equipped.weapon ? " [EQUIPPED]" : "") +
        (it.id === s.equipped.armor ? " [WORN]" : "");
      const uses = (it.uses != null ? ` | uses:${it.uses}` : "");
      return `- ${it.id}: ${it.name} (${it.type})${uses}${eq}`;
    }).join("\n");
    return `[INVENTORY]\n${lines}`;
  }

  function ensureShop(s) {
    // Refresh shop once per break entry (or if stale)
    if (s.phase !== "break") return;
    if (s.lastShopAt && now() - s.lastShopAt < 15_000 && s.shop?.length) return;

    s.lastShopAt = now();

    // Core catalog
    const catalog = [
      { id: "medkit", name: "Medkit", type: "consumable", price: 35, desc: "+35 HP." , uses: 1 },
      { id: "painkill", name: "Painkillers", type: "consumable", price: 18, desc: "+15 HP." , uses: 1 },
      { id: "armor_light", name: "Light Armor Vest", type: "armor", price: 55, desc: "Reduces incoming harm (narrative).", tier: 1 },
      { id: "armor_heavy", name: "Heavy Plate Carrier", type: "armor", price: 95, desc: "Big protection, slows you (narrative).", tier: 2 },

      { id: "pistol_9mm", name: "9mm Pistol", type: "weapon", price: 60, desc: "Common sidearm. Uses 9mm.", ammoType: "9mm" },
      { id: "smg_9mm", name: "9mm SMG", type: "weapon", price: 110, desc: "Fast, loud, hungry. Uses 9mm.", ammoType: "9mm" },
      { id: "rifle_556", name: "5.56 Carbine", type: "weapon", price: 140, desc: "Accurate mid-range. Uses 5.56.", ammoType: "5.56" },
      { id: "shotgun_12g", name: "12g Shotgun", type: "weapon", price: 125, desc: "Close-range eraser. Uses 12g.", ammoType: "12g" },

      { id: "ammo_9mm_60", name: "9mm x60", type: "ammo", price: 25, desc: "+60 9mm.", ammoType: "9mm", amount: 60 },
      { id: "ammo_556_60", name: "5.56 x60", type: "ammo", price: 40, desc: "+60 5.56.", ammoType: "5.56", amount: 60 },
      { id: "ammo_12g_20", name: "12g x20", type: "ammo", price: 35, desc: "+20 12g.", ammoType: "12g", amount: 20 },

      { id: "gren_frag", name: "Frag Grenade", type: "consumable", price: 30, desc: "One big problem becomes small problems.", uses: 1 },
      { id: "flashbang", name: "Flashbang", type: "consumable", price: 22, desc: "Blind & break pushes.", uses: 1 }
    ];

    // Rotation: pick a consistent subset with slight wave-based bias
    const wave = s.wave;
    const mustHave = ["medkit", "painkill", "ammo_9mm_60", "gren_frag"];
    const pool = catalog.filter(x => !mustHave.includes(x.id));

    // Cheap deterministic shuffle
    let rng = (s.seed + wave * 1337) >>> 0;
    function rand() { rng = (rng * 1664525 + 1013904223) >>> 0; return rng / 4294967296; }
    pool.sort(() => rand() - 0.5);

    const picks = pool.slice(0, 6 + clamp(Math.floor(wave / 2), 0, 4));
    s.shop = mustHave.map(id => catalog.find(x => x.id === id)).filter(Boolean).concat(picks);
  }

  function formatShop(s) {
    ensureShop(s);
    if (s.phase !== "break") return "Shop is CLOSED during combat. Survive first. (/next during break starts the next wave.)";
    const lines = s.shop.map(it => `- ${it.id} | $${it.price} | ${it.name} — ${it.desc}`).join("\n");
    return `[SHOP - OPEN]
Credits: ${s.credits}

${lines}

Use: /buy <itemId>`;
  }

  function addItem(s, item) {
    // Stack ammo by directly adding to ammo reserves; don't put ammo boxes in inventory.
    if (item.type === "ammo") {
      s.ammo[item.ammoType] = (s.ammo[item.ammoType] ?? 0) + (item.amount ?? 0);
      return { ok: true, msg: `Loaded reserves: +${item.amount} ${item.ammoType}.` };
    }

    // If item already exists and is consumable with uses, stack uses.
    const existing = s.inventory.find(x => x.id === item.id);
    if (existing && existing.type === "consumable" && existing.uses != null && item.uses != null) {
      existing.uses += item.uses;
      return { ok: true, msg: `Stacked ${item.name}. (uses now: ${existing.uses})` };
    }

    s.inventory.push(JSON.parse(JSON.stringify(item)));
    return { ok: true, msg: `Added: ${item.name}.` };
  }

  function findItem(s, id) {
    return s.inventory.find(x => x.id === id);
  }

  function dropItem(s, id) {
    // Prevent dropping default shiv so user can't softlock.
    if (id === "shiv") return { ok: false, msg: "Nice try. The shiv is bonded to your soul (and my ratings)." };

    const idx = s.inventory.findIndex(x => x.id === id);
    if (idx < 0) return { ok: false, msg: `You don't have "${id}".` };

    const it = s.inventory[idx];
    s.inventory.splice(idx, 1);
    if (s.equipped.weapon === id) s.equipped.weapon = "shiv";
    if (s.equipped.armor === id) s.equipped.armor = "none";
    return { ok: true, msg: `Dropped: ${it.name}.` };
  }

  function equipItem(s, id) {
    const it = findItem(s, id);
    if (!it) return { ok: false, msg: `You don't have "${id}".` };
    if (it.type === "weapon") {
      s.equipped.weapon = it.id;
      return { ok: true, msg: `Equipped weapon: ${it.name}.` };
    }
    if (it.type === "armor") {
      s.equipped.armor = it.id;
      return { ok: true, msg: `Put on armor: ${it.name}.` };
    }
    return { ok: false, msg: `${it.name} can't be equipped.` };
  }

  function useItem(s, id) {
    const it = findItem(s, id);
    if (!it) return { ok: false, msg: `You don't have "${id}".` };
    if (it.type !== "consumable") return { ok: false, msg: `${it.name} isn't usable like that.` };

    // Effects
    let heal = 0;
    if (id === "ragband") heal = 10;
    if (id === "painkill") heal = 15;
    if (id === "medkit") heal = 35;

    if (heal > 0) {
      const before = s.hp;
      s.hp = clamp(s.hp + heal, 0, s.hpMax);
      const gained = s.hp - before;
      // consume
      if (it.uses != null) it.uses -= 1;
      if (it.uses != null && it.uses <= 0) dropItem(s, id); // removes and handles equip safety
      return { ok: true, msg: `Used ${it.name}: +${gained} HP.` };
    }

    // Grenade/flash: leave narrative effect to Murdermaster
    if (id === "gren_frag" || id === "flashbang") {
      if (it.uses != null) it.uses -= 1;
      if (it.uses != null && it.uses <= 0) dropItem(s, id);
      return { ok: true, msg: `Armed ${it.name}. (Describe your throw/action in your next message.)` };
    }

    return { ok: false, msg: `No effect defined for ${it.name}.` };
  }

  function generateLoot(s) {
    // Loot appears after /loot, best used in break phase.
    const wave = s.wave;

    const lootPool = [
      { id: "bandage", name: "Field Bandage", type: "consumable", desc: "+15 HP.", value: 10, uses: 1 },
      { id: "painkill", name: "Painkillers", type: "consumable", desc: "+15 HP.", value: 12, uses: 1 },
      { id: "ammo_9mm_30", name: "9mm x30", type: "ammo", desc: "+30 9mm.", value: 10, ammoType: "9mm", amount: 30 },
      { id: "ammo_556_30", name: "5.56 x30", type: "ammo", desc: "+30 5.56.", value: 18, ammoType: "5.56", amount: 30 },
      { id: "ammo_12g_10", name: "12g x10", type: "ammo", desc: "+10 12g.", value: 16, ammoType: "12g", amount: 10 },
      { id: "knife", name: "Combat Knife", type: "weapon", desc: "Better reach than a shiv.", value: 20 },
      { id: "pistol_9mm", name: "9mm Pistol", type: "weapon", desc: "Uses 9mm.", value: 35, ammoType: "9mm" },
      { id: "armor_light", name: "Light Armor Vest", type: "armor", desc: "Basic protection.", value: 30, tier: 1 }
    ];

    // wave scaling: more rolls, better odds later
    let rng = (s.seed + wave * 9001 + Math.floor(now() / 60000)) >>> 0;
    function rand() { rng = (rng * 1103515245 + 12345) >>> 0; return (rng & 0x7fffffff) / 0x80000000; }

    const rolls = 2 + clamp(Math.floor(wave / 2), 0, 4);
    const found = [];
    for (let i = 0; i < rolls; i++) {
      const pick = lootPool[Math.floor(rand() * lootPool.length)];
      // Later waves bias toward better loot
      if (wave >= 3 && rand() < 0.25) {
        // small upgrade chance: add credits instead
        const cash = 8 + Math.floor(rand() * (10 + wave * 3));
        found.push({ id: "__credits__", name: `Credits +${cash}`, type: "credits", amount: cash });
      } else {
        found.push(JSON.parse(JSON.stringify(pick)));
      }
    }
    s.lastLoot = found;
    return found;
  }

  function formatLootList(s) {
    if (!s.lastLoot?.length) return "No loot cached. Use /loot to search bodies/crates.";
    const lines = s.lastLoot.map(it => {
      if (it.type === "credits") return `- credits: +${it.amount}`;
      return `- ${it.id}: ${it.name} (${it.type})`;
    }).join("\n");
    return `[LOOT FOUND]\n${lines}\n\nAuto-claimed. (Use /inv to review.)`;
  }

  function claimLoot(s) {
    const loot = generateLoot(s);
    let gainedCredits = 0;
    loot.forEach(it => {
      if (it.type === "credits") {
        gainedCredits += it.amount ?? 0;
      } else {
        addItem(s, it);
      }
    });
    if (gainedCredits) s.credits += gainedCredits;
  }

  function buy(s, id) {
    if (s.phase !== "break") return { ok: false, msg: "Buying mid-combat is a great way to die stupid. Wait for break." };
    ensureShop(s);
    const it = s.shop.find(x => x.id === id);
    if (!it) return { ok: false, msg: `Shop doesn't have "${id}" right now.` };
    if (s.credits < it.price) return { ok: false, msg: `Not enough credits. Need $${it.price}, you have $${s.credits}.` };

    s.credits -= it.price;
    const res = addItem(s, it);
    return { ok: true, msg: `Bought ${it.name} for $${it.price}. ${res.msg}` };
  }

  function nextPhase(s) {
    if (s.phase === "combat") {
      // End combat -> break
      s.phase = "break";
      // reward for “clearing” wave (narrative)
      const bonus = 20 + Math.floor(s.wave * 6);
      s.credits += bonus;
      s.streak += 1;
      ensureShop(s);
      postSystem(
        `📣 [BREAK PERIOD]\nWave ${s.wave} is DOWN. Crowd's screaming.\nBonus payout: +$${bonus}\n\nUse: /loot, /shop, /buy, /equip, /use\nWhen ready: /next`
      );
      postSystem(formatState(s));
      return;
    }

    if (s.phase === "break") {
      // Start next wave
      s.phase = "combat";
      s.wave += 1;
      postSystem(`📣 [WAVE ${s.wave} START]\nBreak is over. Gates clank. Footsteps multiply.\nMURDERMASTER is watching. Move.`);
      postSystem(formatState(s));
      return;
    }
  }

  // --- Command handling ---
  function handleCommand(raw) {
    const s = getState();
    const parts = raw.trim().split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const arg = parts.slice(1).join(" ").trim();

    if (cmd === "/status") {
      postSystem(formatState(s));
      return true;
    }

    if (cmd === "/inv") {
      postSystem(formatInv(s));
      return true;
    }

    if (cmd === "/shop") {
      postSystem(formatShop(s));
      return true;
    }

    if (cmd === "/buy") {
      if (!arg) { postSystem('Usage: /buy <itemId>  (Example: /buy medkit)'); return true; }
      const res = buy(s, arg);
      postSystem(res.ok ? `✅ ${res.msg}` : `❌ ${res.msg}`);
      return true;
    }

    if (cmd === "/equip") {
      if (!arg) { postSystem('Usage: /equip <itemId>  (Example: /equip pistol_9mm)'); return true; }
      const res = equipItem(s, arg);
      postSystem(res.ok ? `✅ ${res.msg}` : `❌ ${res.msg}`);
      return true;
    }

    if (cmd === "/use") {
      if (!arg) { postSystem('Usage: /use <itemId>  (Example: /use medkit)'); return true; }
      const res = useItem(s, arg);
      postSystem(res.ok ? `✅ ${res.msg}` : `❌ ${res.msg}`);
      return true;
    }

    if (cmd === "/drop") {
      if (!arg) { postSystem('Usage: /drop <itemId>'); return true; }
      const res = dropItem(s, arg);
      postSystem(res.ok ? `✅ ${res.msg}` : `❌ ${res.msg}`);
      return true;
    }

    if (cmd === "/loot") {
      if (s.phase !== "break") {
        postSystem("❌ Looting is for break periods—unless you want to rummage in the open like a donor.");
        return true;
      }
      claimLoot(s);
      postSystem(formatLootList(s));
      return true;
    }

    if (cmd === "/next") {
      nextPhase(s);
      return true;
    }

    return false;
  }

  // --- Hook into new user messages ---
  let reentryGuard = false;

  function onMessageAdded({ message }) {
    if (reentryGuard) return;
    if (!message || typeof message.content !== "string") return;

    // Only intercept user-typed slash commands.
    const txt = message.content.trim();
    if (!txt.startsWith("/")) return;

    const handled = handleCommand(txt);
    if (!handled) return;

    // Prevent the command from going to the AI by removing it (best-effort).
    try {
      reentryGuard = true;
      // Remove the most recent user command message to keep chat clean.
      const msgs = oc.thread.messages;
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        if (m && m.author === "user" && typeof m.content === "string" && m.content.trim() === txt) {
          msgs.splice(i, 1);
          break;
        }
      }
    } catch (e) {
      // If removal fails, it will just appear in chat—still okay.
    } finally {
      reentryGuard = false;
    }
  }

  // Attach listener once
  try {
    if (!window.__MURDERMASTER_BOUND__) {
      window.__MURDERMASTER_BOUND__ = true;

      // Perchance commonly supports: oc.thread.on("MessageAdded", fn)
      if (window.oc?.thread?.on) {
        oc.thread.on("MessageAdded", onMessageAdded);
      }

      // Startup banner (once)
      const s = getState();
      postSystem(
        `📣 THE MURDERMASTER ONLINE.\n` +
        `Commands: /status /inv /loot /shop /buy /equip /use /drop /next\n\n` +
        `Tip: When you clear a wave, hit /next to enter BREAK. When ready, /next again to start the next wave.`
      );
      postSystem(formatState(s));
    }
  } catch (e) {
    console.error(e);
  }
})();