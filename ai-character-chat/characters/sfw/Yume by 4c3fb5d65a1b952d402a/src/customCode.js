// console.log(window);
// console.log(document)
var promiseChain;
let currMsgIdx = 0;

oc.thread.on("MessageAdded", async function({message}) {
  if (message.author != "ai") {return;}
  try {
    const messagesForImageGen = getLastMessages(5);

    const thisMsgId = ++currMsgIdx
    // Create placeholder message so the conversation can continue
    oc.thread.messages.push({
      content: `<p style="color:gray;font-style:italic;opacity:0.7;">image gen in progress…</p>`, //"image gen in progress...",
      author: "ai",
      hiddenFrom: ["ai"],
      expectsReply: false,
      customData: {customImageGenId: thisMsgId}
    });

    const instruct = getPrompt(messagesForImageGen);

    var currGenPromise = oc.getInstructCompletion({
      instruction: instruct,
      startWith: "<image>",
      stopSequences: ["</image>"]
    }).then(result => {
      console.log("gen complete, replace msg with id:", thisMsgId);
      
      result = result.text;
      result = result.trim().replace(/---/g, "").trim();
      replaceMessage(thisMsgId, result);
    }, (err) => console.log("Rejected promise,", err));

  } catch(err) {
    console.log(err);
  }
});
try {
  // Generate imagePromptTriggers if it was empty
  if (!oc.character.imagePromptTriggers) {
    let triggerPrompt = `Describe in detail the distinctive appearance of ${oc.character.name}, including hair color and style, eye color, facial features, and any unique physical attributes, while adhering to a concise format that strictly limits the description to one or two sentences.\n` +
                        `The information about ${oc.character.name} whom you have to describe, follows here (the text between ---):\n` +
                        `---\n` +
                        oc.character.roleInstruction +
                        `\n` +
                        `---\n`;

    // my first prompt, don't know which one is better...
    // let triggerPrompt = `You are describing the appearance of ${oc.character.name} - an imaginary character.\n` +
    //                     `You must summarize the appearance concisely in a nutshell.\n` +
    //                     `!Only describe the appearance, nothing else!\n` +
    //                     `!(Newlines are not allowed)!\n` +
    //                     `Examples:\n` +
    //                     `---` +
    //                     `Chloe has medium-length green hair.\n` +
    //                     `Katie has brown hair, green eyes and a bob haircut. She[...]\n` +
    //                     `---` +
    //                     `The information about ${oc.character.name} whom you have to visually describe, follows here:\n` +
    //                     oc.character.roleInstruction;

    await oc.getInstructCompletion({
      startWith: `${oc.character.name}: `,
      instruction: triggerPrompt,
      stopSequences: ["\n"]
    }).then(x => {
      oc.character.imagePromptTriggers = x.toString().trim().replace(/^---|---$/g, "").trim();
    });
  }
} catch(e) { console.log(e); }
if (!oc.character.imagePromptSuffix) {
  // defaults to Painted Anime, I guess thats better than nothing?
  oc.character.imagePromptSuffix = ", art by atey ghailan, painterly anime style at pixiv, art by kantoku, in art style of redjuice/necömi/rella/tiv pixiv collab, your name anime art style, masterpiece digital painting, exquisite lighting and composition, inspired by wlop art style, 8k, sharp, very detailed, high resolution, illustration.\n\n" +
                                   "Overall, it's an absolute world-class masterpiece painterly anime-inspired digital art. It's an aesthetically pleasing painterly anime-inspired digital artwork with impeccable attention to detail and impressive composition."
}

function replaceMessage(msgId, result) {
  // backwards iteration because message is most likely somewhere at the end of the array
  for (let index = oc.thread.messages.length - 1; index >= 0; index--) {
    const msg = oc.thread.messages[index];
    if (msg.customData.customImageGenId == msgId) {
      oc.thread.messages[index].content = result;
      break;
    }
  }
}

function getPrompt(messages) {
  return `Your task is to generate an image based on the last couple messages of a chat.` +
    `Your reply will follow the below format (between ---)` +
    `---` +
    `<image>` +
    `Background: One sentence description or less of physical space character is in. Avoid using names or proper nouns to describe this. Never reference as simply “the same as before” or any variation, include the same sentence here as the prior entry to keep the visual style similar.` +
    `${oc.character.name} Clothes: One Sentence description or less of what ${oc.character.name} is wearing this should remain consistent from image to image and will only change based on action in the narrative. ` +
    `${oc.character.name} Action: One sentence description of less of what ${oc.character.name} is doing. ` +
    `${oc.character.name} Expression: One sentence description of less of the facial expression ${oc.character.name} has.` +
    `</image>` +
    `---` +
    `The messages begin now:\n\n\n\n` +
    messages.join("\n");
}

function getLastMessages(num) {
    if (!num) {num = 5}

    var messagesRef = oc.thread.messages.map(x => { return `[${x.author}]: ${x.content}`; });
    var len = messagesRef.length;
    if (len <= num) {
      return messagesRef;
    }

    var from = Math.max(len - num, 0);
    return messagesRef.slice(from, len-1);
}
