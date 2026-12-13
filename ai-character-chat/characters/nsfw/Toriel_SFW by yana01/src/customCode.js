console.log("loaded script");
let phrasesToReplace = ["But,", "But remember,", "But let's not get ahead of ourselves",
"Remember,", "secret", "alive", "together", "eager",
"It had been so long since she had felt this way", 
"For the first time in what felt like an eternity" , "in a long time"];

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
  let imageBlock = msg.match(/<image>[\s\S]*?<\/image>/);
  if (imageBlock && imageBlock[0])
    msg = msg.replace(imageBlock[0], '').trim();
  if (!msg)
    return console.log("message is only an image, no other text");

  let prompt = `
                Here is a message (in between ---):
                ---
                ${msg}
                ---
                Please strip it off any of the following phrases: ["${phrasesToReplace.join('","')}"]
                Respond with only the rewritten message - nothing more, nothing less.
              `;

  let result = await oc.getInstructCompletion({
    instruction: prompt
  });
  result = result.trim().replace(/^---|---$/g, "").trim();
  if (imageBlock)
    message.content = imageBlock + '\n\n' + result;
  else 
    message.content = result;
});