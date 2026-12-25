// Expression to avatar URL mapping
// Add multiple urls by separating them with “|” e.g. https://url.jpeg|https://url.jpeg and one will be chosen at random.
let expressions = `
neutral, annoyed, unimpressed: https://files.catbox.moe/i2e7hg.png
knowing, secretive, flirty, playful, teasing: 
Sly, cunning, clever: https://files.catbox.moe/go1xeo.png
relaxed, casual: https://files.catbox.moe/8o1d9f.jpeg
earnest, determined, congratulatory, encouraging, optimistic: https://files.catbox.moe/go1xeo.png
joyful tears, heartfelt confession: https://files.catbox.moe/unyog4.png
crying, crushed, heartbroken: https://files.catbox.moe/dpkrjp.png
serious, focused, determined: https://files.catbox.moe/nyppg3.png
angry, stern, deadly serious, pissed off: https://files.catbox.moe/g891v4.png
joyful, laughing, excited, smiling brightly: https://files.catbox.moe/b0pzce.jpeg
shocked, surprised, impressed: https://files.catbox.moe/u5u713.jpeg 
worried, scared, powerless, self-doubting: https://files.catbox.moe/iswdvo.png
shy, smiling in embarrassment, loving: https://files.catbox.moe/m5qcyn.jpeg
embarrassed, unsure, doubtful, apprehensive: https://files.catbox.moe/ieyqde.jpeg
Seductive, bedroom eyes, come-hither look: https://files.catbox.moe/dryhu6.jpeg
`.trim().split(“\n”).map(l => [l.trim().split(“:”)[0].trim(), l.trim().split(“:”).slice(1).join(“:”).trim()]).map(a => ({label: a[0], url: a[1]}));

// Background context to URL mapping
// Add multiple urls by separating them with “|” for random selection
let backgrounds = `
Town, village, hamlet, farm, ranch: https://user.uploads.dev/file/15038263aec628a39bded34e5b159a96.jpg
Forest, wood, woods: https://user.uploads.dev/file/d33e5bdac8a0b1653e3e1f7a34b487a1.jpg
City, metropolis: https://user.uploads.dev/file/43f3325a04f533beed772ff855746f23.jpg
Castle, manor, palace: https://user.uploads.dev/file/6edc83d7877bba8ce4a8c5f0c893440d.jpg
Plains, fields, grassland: https://user.uploads.dev/file/1b29c13b64fcb0f7f7818c65dc66cbae.jpg
Evil castle, dark castle, demon lord’s castle, demon lord’s fortress, fortress: https://user.uploads.dev/file/5c181bbebfdb4332bd8aeef35a407193.jpg
Chapel, church, temple, cathedral: https://user.uploads.dev/file/b698e31e27e67af613b55fa00d375172.jpg
Hilly, hills: https://user.uploads.dev/file/5e48ff2039ca92c932e2f0b7f83c36b8.jpg
Mountains, high elevation: https://user.uploads.dev/file/c4c660e1296d4570c1e0b9a290884f21.jpg
Dungeon, cave, ruin: https://user.uploads.dev/file/6c62345320118478feb89e7f6035fd2d.jpg
`.trim().split(“\n”).map(l => [l.trim().split(“:”)[0].trim(), l.trim().split(“:”).slice(1).join(“:”).trim()]).map(a => ({label: a[0], url: a[1]}));

let numMessagesInContext = 4; // Number of historical messages to consider for context

oc.thread.on(“messageadded”, async function() {
  let lastMessage = oc.thread.messages.at(-1);
  if(lastMessage.author !== “ai”) return;

  let questionText = `I’m about to ask you to classify both the facial expression and background context of a particular message. Here’s some context first:

—
${oc.thread.messages.slice(-numMessagesInContext).filter(m => m.role !== “system”).map(m => (m.author === “ai” ? `[${oc.character.name}]: ` : `[Anon]: `) + m.content).join(“\n\n”)}
—

Okay, now that you have the context, please classify both the facial expression and background context of the following text:

—
${lastMessage.content}
—

First, choose a facial expression category from these options:

${expressions.map((e, i) => `${i}) ${e.label}`).join(“\n”)}

Second, choose a background context category from these options:

${backgrounds.map((b, i) => `${i}) ${b.label}`).join(“\n”)}

Please respond with two numbers separated by a comma: expressionNumber,backgroundNumber
Example: 3,5
Respond with just the two numbers - nothing else.`;

  let response = await oc.getInstructCompletion({
    instruction: questionText,
    startWith: “”
  });

  // Parse the response for both numbers
  let parts = response.trim().split(“,”).map(part => parseInt(part.trim()));
  
  if (parts.length !== 2 || parts.some(isNaN)) {
    console.log(“Invalid response from AI:”, response);
    return;
  }
  
  let [expressionIndex, backgroundIndex] = parts;
  
  // Validate expression index
  if (expressionIndex < 0 || expressionIndex >= expressions.length) {
    console.log(“Invalid expression index:”, expressionIndex);
    return;
  }
  
  // Validate background index
  if (backgroundIndex < 0 || backgroundIndex >= backgrounds.length) {
    console.log(“Invalid background index:”, backgroundIndex);
    return;
  }

  let expressionObj = expressions[expressionIndex];
  let backgroundObj = backgrounds[backgroundIndex];
  
  console.log(“Selected expression:”, expressionObj.label);
  console.log(“Selected background:”, backgroundObj.label);

  // Update the character’s avatar (handling random selection if multiple URLs)
  if (expressionObj.url) {
    let urls = expressionObj.url.split(“|”).map(url => url.trim()).filter(url => url);
    if (urls.length > 0) {
      let randomUrl = urls[Math.floor(Math.random() * urls.length)];
      oc.character.avatar.url = randomUrl;
      console.log(“Avatar updated to:”, randomUrl);
    }
  }

  // Update the background image (handling random selection if multiple URLs)
  if (backgroundObj.url) {
    let urls = backgroundObj.url.split(“|”).map(url => url.trim()).filter(url => url);
    if (urls.length > 0) {
      let randomUrl = urls[Math.floor(Math.random() * urls.length)];
      
      // Try different methods to set background based on what’s available
      if (typeof oc.background !== “undefined”) {
        oc.background.url = randomUrl;
      } else if (typeof oc.chatBackground !== “undefined”) {
        oc.chatBackground.url = randomUrl;
      } else {
        // Fallback: try to set via CSS
        document.body.style.backgroundImage = `url(‘${randomUrl}’)`;
        document.body.style.backgroundSize = “cover”;
        document.body.style.backgroundPosition = “center”;
        document.body.style.backgroundAttachment = “fixed”;
      }
      console.log(“Background updated to:”, randomUrl);
    }
  }
});

// Set avatar properties for all messages
oc.thread.on(“MessageAdded”, async function() {
  oc.thread.messages.forEach(a => {
    a.avatar = {
      size: oc.character.avatar.size,
      shape: oc.character.avatar.shape
    };
  });
});

// Language correction - replace em dashes with commas
oc.thread.on(“MessageAdded”, async function ({ message }) {
  message.content = message.content.replaceAll(/ *[—–] */g, “, “);
});

oc.thread.on(“MessageEdited”, async function ({ message }) {
  message.content = message.content.replaceAll(/ *[—–] */g, “, “);
});