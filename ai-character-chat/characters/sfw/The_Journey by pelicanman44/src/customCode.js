// -------------------------------
// 1. Configuration & Data
// -------------------------------

// Background context to URL mapping (multiple URLs separated by "|" for random selection)
let backgrounds = `
Town, village, hamlet, farm, ranch: https://user.uploads.dev/file/15038263aec628a39bded34e5b159a96.jpg
Forest, wood, woods: https://user.uploads.dev/file/d33e5bdac8a0b1653e3e1f7a34b487a1.jpg
City, metropolis: https://user.uploads.dev/file/43f3325a04f533beed772ff855746f23.jpg
Castle, manor, palace: https://user.uploads.dev/file/6edc83d7877bba8ce4a8c5f0c893440d.jpg
Plains, fields, grassland: https://user.uploads.dev/file/1b29c13b64fcb0f7f7818c65dc66cbae.jpg
Evil castle, dark castle, demon lord's castle, demon lord's fortress, fortress: https://user.uploads.dev/file/5c181bbebfdb4332bd8aeef35a407193.jpg
Chapel, church, temple, cathedral: https://user.uploads.dev/file/b698e31e27e67af613b55fa00d375172.jpg
Hilly, hills: https://user.uploads.dev/file/5e48ff2039ca92c932e2f0b7f83c36b8.jpg
Mountains, high elevation: https://user.uploads.dev/file/c4c660e1296d4570c1e0b9a290884f21.jpg
Dungeon, cave, ruin: https://user.uploads.dev/file/6c62345320118478feb89e7f6035fd2d.jpg
`.trim().split("\n").map(l => [l.trim().split(":")[0].trim(), l.trim().split(":").slice(1).join(":").trim()]).map(a => ({label: a[0], url: a[1]}));

let numMessagesInContext = 4; // Number of historical messages to consider for background classification

// -------------------------------
// 2. Helper Functions (Image Tags)
// -------------------------------

// Parse an <image> block and return { subject, appearance }
function parseImageTag(content) {
  const lines = content.split('\n');
  let subject = null;
  let appearance = null;

  for (let line of lines) {
    // Match "Field: value" – handles both straight and curly apostrophes
    const match = line.match(/^\s*([A-Za-z’'ʼ\s]+?):\s*(.*)$/);
    if (!match) continue;
    const field = match[1].trim().toLowerCase().replace(/[’'ʼ]/g, "'"); // normalize apostrophe
    const value = match[2].trim();

    if (field === 'subject') {
      subject = value;
    } else if (field === "subject's appearance" || field === "subject’s appearance") {
      appearance = value;
    }
  }
  return { subject, appearance };
}

// Update imagePromptTriggers for a given character name with its appearance
function updateImagePromptTriggers(name, appearance) {
  if (!name || !appearance) return;

  // Get current triggers as an array of lines
  let triggers = (oc.character.imagePromptTriggers || '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0);

  // Build a map of existing triggers (case‑sensitive exact match for the name)
  const triggerMap = new Map();
  for (let line of triggers) {
    const colonIndex = line.indexOf(':');
    if (colonIndex === -1) continue; // malformed line, skip
    const trigger = line.slice(0, colonIndex).trim();
    const desc = line.slice(colonIndex + 1).trim();
    triggerMap.set(trigger, desc);
  }

  // Update or add the entry for this name
  triggerMap.set(name, appearance);

  // Rebuild the triggers string
  const newTriggers = Array.from(triggerMap.entries())
    .map(([trigger, desc]) => `${trigger}: ${desc}`)
    .join('\n');

  oc.character.imagePromptTriggers = newTriggers;
}

// -------------------------------
// 3. Event Listeners
// -------------------------------

// --- Background update on each AI message ---
oc.thread.on("MessageAdded", async function() {
  let lastMessage = oc.thread.messages.at(-1);
  if (lastMessage.author !== "ai") return;

  // Build context (exclude system messages)
  let contextMessages = oc.thread.messages
    .slice(-numMessagesInContext)
    .filter(m => m.author !== "system")
    .map(m => (m.author === "ai" ? `[${oc.character.name}]: ` : `[Anon]: `) + m.content)
    .join("\n\n");

  let questionText = `I'm about to ask you to classify the background context of a particular message. Here's some context first:

—
${contextMessages}
—

Okay, now that you have the context, please classify the background context of the following text:

—
${lastMessage.content}
—

Choose a background context category from these options:

${backgrounds.map((b, i) => `${i}) ${b.label}`).join("\n")}

Please respond with just the number of the chosen category – nothing else.`;

  let response = await oc.getInstructCompletion({
    instruction: questionText,
    startWith: ""
  });

  // Extract the first number from the response
  let match = response.trim().match(/^\d+/);
  if (!match) {
    console.log("No number found in AI response:", response);
    return;
  }
  let backgroundIndex = parseInt(match[0]);

  if (backgroundIndex < 0 || backgroundIndex >= backgrounds.length) {
    console.log("Invalid background index from AI:", backgroundIndex);
    return;
  }

  let backgroundObj = backgrounds[backgroundIndex];
  console.log("Selected background:", backgroundObj.label);

  // Update the background using a scene message
  if (backgroundObj.url) {
    let urls = backgroundObj.url.split("|").map(url => url.trim()).filter(url => url);
    if (urls.length > 0) {
      let randomUrl = urls[Math.floor(Math.random() * urls.length)];

      // Push a system message with the scene – this sets the active background
      oc.thread.messages.push({
        author: "system",
        hiddenFrom: ["user"],        // Don't show this message to the user
        expectsReply: false,          // AI should not reply to it
        content: "",                  // Empty content so it's invisible
        scene: {
          background: {
            url: randomUrl
            // You can also add a filter if desired: filter: "brightness(0.8)"
          }
        }
      });

      console.log("Background updated via scene to:", randomUrl);
    }
  }
});

// --- Set avatar properties for all messages (size & shape) ---
oc.thread.on("MessageAdded", async function() {
  oc.thread.messages.forEach(msg => {
    msg.avatar = {
      size: oc.character.avatar.size,
      shape: oc.character.avatar.shape
    };
  });
});

// --- Language correction - replace em dashes with commas ---
oc.thread.on("MessageAdded", async function ({ message }) {
  message.content = message.content.replaceAll(/ *[—–] */g, ", ");
});

oc.thread.on("MessageEdited", async function ({ message }) {
  message.content = message.content.replaceAll(/ *[—–] */g, ", ");
});

// --- Extract image prompts from <image> tags in AI messages ---
oc.thread.on('MessageAdded', function ({ message }) {
  if (message.author !== 'ai') return; // only process AI messages

  const content = message.content;

  // Find all <image>...</image> blocks
  const imageTagRegex = /<image>([\s\S]*?)<\/image>/gi;
  let match;
  while ((match = imageTagRegex.exec(content)) !== null) {
    const inner = match[1];
    const { subject, appearance } = parseImageTag(inner);
    if (subject && appearance) {
      updateImagePromptTriggers(subject, appearance);
    }
  }
});