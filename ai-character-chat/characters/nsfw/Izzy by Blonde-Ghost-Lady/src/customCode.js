let chars = []; // Initialize chars outside the event listener
let firstCharRole = "";

// Process role instructions only once when the script starts
if (oc.character.roleInstruction) {
  const split = oc.character.roleInstruction.split(/---/);
  firstCharRole = split[0];
  chars = split.map(str => {
    let char = null;
    let match = str.match(/([^;]+); *(?:img *= *"([^\"]+)";)? *(?:reminder *= *"([^\"]+)";)?(.+)/s)
    if (match)
      char = new Object({
        name: match[1],
        url: match[2] || oc.character.avatar.url,
        reminder: match[3] || "",
        role: match[4],
      });
    return char;
  }).filter(char => char !== null);

  // console.log("Initial Chars@@", chars); // Removed this line

  // Set the initial character's role
  swapRole("default");
}

function swapRole(index = "random") {
  console.log("swapRole called with index:", index); // Added log

  if (!oc || !oc.thread || !oc.thread.character) {
    console.error("Error: oc or oc.thread or oc.thread.character is not initialized.");
    return;
  }

  if (chars.length === 0) {
    console.warn("No characters defined.");
    return;
  }

  let char;
  if (typeof index === "number" && index >= 0 && index < chars.length) {
    char = chars[index];
  } else if (index === "random") {
    const randomIndex = Math.floor(Math.random() * chars.length);
    char = chars[randomIndex];
  } else if (index === "default" && firstCharRole) {
    oc.thread.character.name = oc.character.name;
    oc.thread.character.roleInstruction = firstCharRole;
    oc.thread.character.reminderMessage = oc.character.reminderMessage;
    oc.thread.character.avatar = oc.character.avatar;
    console.log("Inside swapRole, set to default:", oc.thread.character); // Added log
    return; // Exit the function after setting the default
  } else {
    console.warn(`Invalid index provided: ${index}. Using a random character.`);
    const randomIndex = Math.floor(Math.random() * chars.length);
    char = chars[randomIndex];
  }

  console.log("Inside swapRole, char:", char); // Added log

  if (char) {
    if (char.name) {
      oc.thread.character.name = char.name;
    } else {
      console.warn("Warning: Selected character has no 'name' property.");
    }
    if (char.role) {
      oc.thread.character.roleInstruction = char.role;
    } else {
      console.warn("Warning: Selected character has no 'role' property.");
    }
    oc.thread.character.reminderMessage = char.reminder ?? "";
    if (char.url) {
      oc.thread.character.avatar = {
        url: char.url,
        size: oc.thread.character.avatar ? oc.thread.character.avatar.size : undefined,
        shape: oc.thread.character.avatar ? oc.thread.character.avatar.shape : undefined,
      };
    } else if (oc.character && oc.character.avatar && oc.character.avatar.url) {
      oc.thread.character.avatar = {
        url: oc.character.avatar.url,
        size: oc.thread.character.avatar ? oc.thread.character.avatar.size : undefined,
        shape: oc.thread.character.avatar ? oc.thread.character.avatar.shape : undefined,
      };
    } else {
      console.warn("Warning: Selected character and default character have no avatar URL.");
    }
    console.log("oc.thread.character after swapRole:", oc.thread.character); // Added log
  } else {
    console.warn("Warning: No character was selected to swap to.");
  }
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getRandomDelay(minMs, maxMs) {
  return Math.random() * (maxMs - minMs) + minMs;
}

oc.thread.on("MessageAdded", async function({ message }) {
  console.log("MessageAdded event triggered:", message); // Added log
  if (message.author === "ai") {
    // Add checks before accessing oc.thread.character
    if (oc && oc.thread && oc.thread.character) {
      message.name = `${oc.thread.character.name} `;
      message.avatar.url = oc.thread.character.avatar.url;
    } else {
      console.error("Error: oc.thread.character is undefined when trying to set message name/avatar.");
      // Optionally set default values to prevent further errors
      message.name = "AI";
      message.avatar.url = "";
    }
    console.log("swapRole('random') called"); // Added log
    swapRole("random"); // Randomly select the next character

    const minDelay = 7000; // Minimum delay in milliseconds (5 seconds)
    const maxDelay = 10000; // Maximum delay in milliseconds (10 seconds)
    const randomDelay = getRandomDelay(minDelay, maxDelay);
    console.log(`Delaying next AI message by ${randomDelay.toFixed(2)}ms`); // Added log
    await delay(randomDelay);

    message.expectsReply = true; // Keep the conversation going after the delay
  } else if (message.author === "user") {
    // The user speaking doesn't directly trigger a character swap in this infinite loop scenario.
    // If you want the user's message to potentially reset to a default character or influence the next speaker,
    // you would add logic here. For the infinite loop, we'll keep it simple.
  }
});
