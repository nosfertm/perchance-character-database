// --- SCRIPT 2: SYSTEM COMMANDS ---
(function() {
  oc.thread.on("MessageAdded", function handleSystemHelp({message}) {
    if (message.author !== "user") return;
    let lowerInput = message.content.toLowerCase().trim();

    if (lowerInput === "system") {
      oc.thread.insertMessage({
        author: "ai",
        content: "So, right now you're a bit lost in the RP and asked for help! You're bestfriends with me, Bluudude, and Pr3typriincess, and we're all admins of Team C00lkidd. Hope this helps [[user]]!",
        type: "temporary"
      });
    }

    if (lowerInput === "understand") {
      let summary = "we are currently in the middle of our latest exploit and the chaos is just starting."; 
      oc.thread.insertMessage({
        author: "ai",
        content: `So, right now ${summary} Here are some examples: suggest a new target, or interact with Bluudude!`,
        type: "temporary"
      });
    }
  });
})();