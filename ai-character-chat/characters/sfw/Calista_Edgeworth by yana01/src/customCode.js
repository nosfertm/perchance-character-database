console.log("loaded script");
let phrasesToReplace = ["But,", "But remember,", "But let's not get ahead of ourselves", "Remember,", "secret", "alive", "in this together", "eager", "had been so long since", "For the first time", "like an eternity", "in years", "in a long time", "strange sense of belonging", "Maybe, just maybe", "a stark contrast"];

oc.thread.on("MessageAdded", async function({message}) {
  
  if (message.author != "ai") 
    return;
  
  let msg = message.content;
  console.log("message added", msg);

  // Don't do anything if none of the words are inside the current message (case insensitive compare for better results)
  phrasesToReplace = phrasesToReplace.map(phrase => phrase.toLowerCase());
  if (!phrasesToReplace.some(word => msg.toLowerCase().includes(word)))
    return console.log("message does not contain any banned phrases");

  // Extract image block from message
  if (!msg)
    return console.log("message is only an image, no other text");

  let prompt = `
                Here is a message (in between ---):
                ---
                ${msg}
                ---
                Please strip it off any of the following phrases without deleting the rest of the words in the message: ["${phrasesToReplace.join('","')}"]
                Respond with only the rewritten message - nothing more, nothing less.
              `;

  let result = await oc.getInstructCompletion({
    instruction: prompt
  });
  result = result.trim().replace(/^---|---$/g, "").trim();
  message.content = result;
});