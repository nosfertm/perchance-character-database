function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getRandomDelay(minMs, maxMs) {
  return Math.random() * (maxMs - minMs) + minMs;
}

let autoReplyEnabled = true; // Flag to control auto-reply

oc.thread.on("MessageAdded", async function({ message }) {
  console.log("MessageAdded event triggered:", message);

  if (message.author === "user" && message.text.toLowerCase() === "forcestop") {
    autoReplyEnabled = false;
    console.log("Auto-reply stopped by user.");
    return; // Exit the event listener to prevent further processing
  }

  if (message.author === "ai" && autoReplyEnabled) {
    const minDelay = 8000; // Minimum delay in milliseconds
    const maxDelay = 10000; // Maximum delay in milliseconds
    const randomDelay = getRandomDelay(minDelay, maxDelay);
    console.log(`Delaying before expecting reply: ${randomDelay.toFixed(2)}ms`);
    await delay(randomDelay);

    message.expectsReply = true; // Signal that the AI is done and expects a reply
    console.log("AI now expects a reply.");
  } else if (message.author === "user" && autoReplyEnabled) {
    // Handle other user messages if needed
    console.log("User sent a message (auto-reply still active).");
  }
});

// To start the auto-reply loop, we might need an initial "fake" AI message
setTimeout(() => {
  if (oc && oc.thread && oc.thread.emit && autoReplyEnabled) {
    oc.thread.emit("MessageAdded", { author: "ai", text: "" });
  } else if (!autoReplyEnabled) {
    console.log("Initial auto-reply trigger skipped because it's disabled.");
  } else {
    console.warn("Warning: Could not emit initial AI message to start loop.");
  }
}, 100);
