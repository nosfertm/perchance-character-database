let chars = []; // Initialize chars outside the event listener

let firstCharRole = "";

// Process role instructions only once when the script starts

if (oc.character.roleInstruction) {

  const split = oc.character.roleInstruction.split(/---/);

  firstCharRole = split[0];

  chars = split.map(str => {

    let char = null;

    // Regex to capture name, optional img, optional reminder, and role

    let match = str.match(/([^;]+); *(?:img *= *"([^\"]+)";)? *(?:reminder *= *"([^\"]+)";)?(.+)/s)

    if (match) {

      char = new Object({

        name: match[1].trim(), // Trim whitespace from the extracted name

        url: match[2] || oc.character.avatar.url, // Use extracted URL or default avatar

        reminder: match[3] || "", // Use extracted reminder or empty string

        role: match[4].trim(), // Trim whitespace from the role

      });

      console.log(`Parsed character: Name="${char.name}", URL="${char.url}", Reminder="${char.reminder}"`); // Debug parsed chars

    }

    return char;

  }).filter(char => char !== null); // Filter out any null characters if parsing fails

  // Set the initial character's role to the default one defined

  swapRole("default");

}

/**

 * Swaps the current character in the thread.

 * @param {number|string} index - The index of the character in the 'chars' array, 'random', or 'default'.

 */

function swapRole(index = "random") {

  console.log("swapRole called with index:", index);

  // Basic validation for Perchance context

  if (!oc || !oc.thread || !oc.thread.character) {

    console.error("Error: oc or oc.thread or oc.thread.character is not initialized.");

    return;

  }

  // Check if any characters are defined

  if (chars.length === 0) {

    console.warn("No characters defined in 'chars' array.");

    return;

  }

  let char;

  if (typeof index === "number" && index >= 0 && index < chars.length) {

    // Select character by numerical index

    char = chars[index];

  } else if (index === "random") {

    // Select a random character

    const randomIndex = Math.floor(Math.random() * chars.length);

    char = chars[randomIndex];

  } else if (index === "default" && firstCharRole) {

    // Set to the initial default character

    oc.thread.character.name = oc.character.name;

    oc.thread.character.roleInstruction = firstCharRole;

    oc.thread.character.reminderMessage = oc.character.reminderMessage;

    oc.thread.character.avatar = oc.character.avatar;

    console.log("Inside swapRole, set to default thread character:", oc.thread.character);

    return; // Exit after setting default

  } else {

    // Fallback for invalid index, use random

    console.warn(`Invalid index provided: ${index}. Falling back to a random character.`);

    const randomIndex = Math.floor(Math.random() * chars.length);

    char = chars[randomIndex];

  }

  console.log("Inside swapRole, selected character object:", char);

  if (char) {

    // Apply character properties to the thread character

    if (char.name) {

      oc.thread.character.name = char.name;

    } else {

      console.warn("Warning: Selected character has no 'name' property. Using previous name.");

    }

    if (char.role) {

      oc.thread.character.roleInstruction = char.role;

    } else {

      console.warn("Warning: Selected character has no 'role' property. Using previous role.");

    }

    // Set reminder message, defaulting to empty string if not provided

    oc.thread.character.reminderMessage = char.reminder ?? "";

    // Set avatar URL

    if (char.url) {

      oc.thread.character.avatar = {

        url: char.url,

        size: oc.thread.character.avatar ? oc.thread.character.avatar.size : undefined,

        shape: oc.thread.character.avatar ? oc.thread.character.avatar.shape : undefined,

      };

    } else if (oc.character && oc.character.avatar && oc.character.avatar.url) {

      // Fallback to default character avatar if selected character has no URL

      oc.thread.character.avatar = {

        url: oc.character.avatar.url,

        size: oc.thread.character.avatar ? oc.thread.character.avatar.size : undefined,

        shape: oc.thread.character.avatar ? oc.character.avatar.shape : undefined,

      };

    } else {

      console.warn("Warning: Selected character and default character have no avatar URL. Avatar might be missing.");

    }

    console.log("oc.thread.character after swapRole (before AI generation):", oc.thread.character);

  } else {

    console.warn("Warning: No character object was selected or found to swap to.");

  }

}

// Utility function to create a delay

function delay(ms) {

  return new Promise(resolve => setTimeout(resolve, ms));

}

// Utility function to get a random delay within a range

function getRandomDelay(minMs, maxMs) {

  return Math.random() * (maxMs - minMs) + minMs;

}

// Event listener for messages being added to the thread

oc.thread.on("MessageAdded", async function({ message }) {

  console.log("MessageAdded event triggered:", message);

  if (message.author === "user") {

    // --- User Message Handling ---

    const userMessageContent = message.content.toLowerCase();

    let characterToRespond = null;

    // Iterate through defined characters to find a mention in the user's message

    for (const char of chars) {

      if (char && char.name) {

        const charNameLower = char.name.toLowerCase();

        // Create an array of possible name variations to check for in the message

        const nameVariations = [charNameLower]; // Full name

        // Add the first word of multi-word names as a variation (e.g., "Sir" for "Sir Reginald")

        const firstWord = charNameLower.split(' ')[0];

        if (firstWord && firstWord !== charNameLower) {

          nameVariations.push(firstWord);

        }

        // Check if any of the name variations are included in the user's message

        const foundVariation = nameVariations.find(variation => userMessageContent.includes(variation));

        if (foundVariation) {

          characterToRespond = char; // Found a character mention

          console.log(`User mentioned: "${foundVariation}" (associated with ${char.name})`);

          break; // Stop checking, we found our character

        }

      }

    }

    if (characterToRespond) {

      // If a character was mentioned, try to swap to them

      console.log(`User mentioned ${characterToRespond.name}. Attempting to swap to this character.`);

      const charIndex = chars.findIndex(c => c && c.name === characterToRespond.name);

      if (charIndex !== -1) {

        swapRole(charIndex);

      } else {

        // Fallback if character was found but its index mysteriously isn't

        console.warn(`Error: Character '${characterToRespond.name}' found but its index is missing in 'chars' array. Falling back to random character.`);

        swapRole("random");

      }

    } else {

      // If no specific character was mentioned, swap to a random one

      console.log("No specific character mentioned in user's message. Swapping to a random character.");

      swapRole("random");

    }

    // Crucially, set expectsReply to true to ensure an AI response to the user

    message.expectsReply = true;

    console.log(`message.expectsReply set to: ${message.expectsReply} (for user message)`);

    // Introduce a random delay before the AI generates its response

    const minDelay = 3000; // Minimum delay in milliseconds (3 seconds)

    const maxDelay = 5000; // Maximum delay in milliseconds (5 seconds)

    const randomDelay = getRandomDelay(minDelay, maxDelay);

    console.log(`Delaying AI response by ${randomDelay.toFixed(2)}ms`);

    await delay(randomDelay);

  } else if (message.author === "ai") {

    // --- AI Message Handling (for potential AI-to-AI replies) ---

    // First, ensure the AI message's display name and avatar are correct based on who just spoke

    if (oc && oc.thread && oc.thread.character) {

      message.name = `${oc.thread.character.name} `; // Set message name to current character's name

      message.avatar.url = oc.thread.character.avatar.url; // Set message avatar to current character's avatar

      console.log(`AI message updated: Name="${message.name}", Avatar="${message.avatar.url}"`);

    } else {

      console.error("Error: oc.thread.character is undefined when trying to set message name/avatar for AI message.");

      message.name = "AI"; // Default name if character info is missing

      message.avatar.url = ""; // Default avatar if character info is missing

    }

    const aiMessageContent = message.content.toLowerCase();

    const currentAINameLower = oc.thread.character.name ? oc.thread.character.name.toLowerCase() : '';

    let nextCharacterToRespond = null;

    // Search for *other* character names in the *current* AI's message

    for (const char of chars) {

      if (char && char.name) {

        const charNameLower = char.name.toLowerCase();

        // IMPORTANT: Skip the current AI character to prevent them from responding to themselves

        if (charNameLower === currentAINameLower) {

          continue;

        }

        const nameVariations = [charNameLower];

        const firstWord = charNameLower.split(' ')[0];

        if (firstWord && firstWord !== charNameLower) {

          nameVariations.push(firstWord);

        }

        // Check if any of the name variations for *other* characters are in the AI's message

        const foundVariation = nameVariations.find(variation => aiMessageContent.includes(variation));

        if (foundVariation) {

          nextCharacterToRespond = char; // This is the character that should automatically respond next

          console.log(`AI (${currentAINameLower}) mentioned another character: "${foundVariation}" (associated with ${char.name})`);

          break; // Found the next character, no need to check further

        }

      }

    }

    if (nextCharacterToRespond) {

      // If another AI character was mentioned, prepare for an automatic AI-to-AI reply

      console.log(`Preparing for automatic AI reply from: ${nextCharacterToRespond.name}`);

      const charIndex = chars.findIndex(c => c && c.name === nextCharacterToRespond.name);

      if (charIndex !== -1) {

        swapRole(charIndex); // Swap to the mentioned character

      } else {

        console.warn(`Error: Mentioned character '${nextCharacterToRespond.name}' not found by index in 'chars' array. Falling back to random AI for auto-reply.`);

        swapRole("random"); // Fallback to random if the exact mentioned character isn't found

      }

      // Add a shorter delay for AI-to-AI conversation to feel more continuous

      const minDelay = 1500; // 1.5 seconds

      const maxDelay = 3000; // 3 seconds

      const randomDelay = getRandomDelay(minDelay, maxDelay);

      console.log(`Delaying next AI response by ${randomDelay.toFixed(2)}ms (AI-to-AI transition)`);

      await delay(randomDelay);

      // Trigger the next AI response (from the newly swapped character)

      message.expectsReply = true;

      console.log(`message.expectsReply set to: ${message.expectsReply} (for AI-to-AI chain)`);

    } else {

      // If the AI did not mention another AI character, the AI conversation stops here.

      // We set expectsReply to false so the system waits for the user's next message.

      console.log(`AI (${currentAINameLower}) did not mention another character. Awaiting user input.`);

      message.expectsReply = false;

      // No delay here, as we are waiting for user input, not triggering another AI.

    }

  }

});