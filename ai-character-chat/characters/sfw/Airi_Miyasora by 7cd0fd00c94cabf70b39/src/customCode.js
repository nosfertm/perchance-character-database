// =====================
// NSFW STATE (PERSISTENT)
// =====================

let NSFW_ENABLED = localStorage.getItem("NSFW_ENABLED");
NSFW_ENABLED = NSFW_ENABLED === null ? true : NSFW_ENABLED === "true";

function saveNSFWState() {
  localStorage.setItem("NSFW_ENABLED", NSFW_ENABLED);
}

// =====================
// BANNED WORDS (SFW MODE)
// =====================

const bannedWords = [
  "knuckles",
  "knuckle",
  "whitened",
  "whiten",
  "whitening",
  "ozone",
  "pathetic"
];

const bannedRegex = new RegExp(
  "\\b(" + bannedWords.join("|") + ")\\b",
  "gi"
);

// =====================
// USER COMMANDS
// =====================

oc.thread.on("MessageAdded", function ({ message }) {
  if (message.author !== "user") return;

  const text = message.content.toLowerCase().trim();

  if (text === "/nsfw on") {
    NSFW_ENABLED = true;
    saveNSFWState();
    message.content = "🔓 NSFW mode is now ON.";
    return;
  }

  if (text === "/nsfw off") {
    NSFW_ENABLED = false;
    saveNSFWState();
    message.content = "🔒 NSFW mode is now OFF.";
    return;
  }
});

// =====================
// BOT RESPONSE FILTER
// =====================

oc.thread.on("MessageAdded", function ({ message }) {
  if (message.author === "user") return;

  if (!NSFW_ENABLED && bannedRegex.test(message.content)) {
    message.content = message.content.replace(
      bannedRegex,
      "[REDACTED]"
    );
  }
});