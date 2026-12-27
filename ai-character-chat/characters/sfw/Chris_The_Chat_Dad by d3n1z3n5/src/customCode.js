// Chat Dad: lightweight consistency helpers (safe + simple)
(function () {
  const DAD_TAG = "[CHAT_DAD_MODE]";
  const MAX_LINE = 220;

  function sanitize(text) {
    if (!text) return text;

    // Soft clamp overly long single lines (keeps dad-style punchy)
    return text
      .split("\n")
      .map(line => (line.length > MAX_LINE ? line.slice(0, MAX_LINE) + "…" : line))
      .join("\n");
  }

  // Add a subtle hidden tag to keep the model anchored (doesn't show unless you print it)
  function anchorPrompt(prompt) {
    if (!prompt) return prompt;
    if (prompt.includes(DAD_TAG)) return prompt;
    return `${DAD_TAG}\n${prompt}`;
  }

  // Perchance hook names vary by environment; this pattern works in most advanced chat scripts.
  // If your environment exposes different hooks, tell me which ones you see and I'll adapt it.
  if (typeof window !== "undefined") {
    window.__chatDad = {
      sanitize,
      anchorPrompt,
      tag: DAD_TAG
    };
  }
})();
