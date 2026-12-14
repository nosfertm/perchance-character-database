let phrasesToReplace = ["secret", "alive", "in this together", "eager", "had been so long since", "For the first time", "like an eternity",
  "in years", "long time", "very long time", "strange sense of belonging", "stark contrast"];
var dict = {
  "But,": ["And,", "Although,", "However,", "Nevertheless,", "Yet,", "Besides this,", "Also,", "Therewith,", "In addition,", "Moreover,", "Furthermore,", "Withal,"],
  "But remember,": ["And remember,", "But remember,", "Remember,", "Besides this, remember,", "Also, remember,", "Nevertheless, remember,", "Therewith, remember,", "In addition, remember,", "Moreover, remember,", "Furthermore, remember,", "Withal, remember,"],
  "Remember,": ["Don't forget,", "Keep in mind,", "Take note,", "Notice,", "It's essential to recall,", "You must remember,", "Let me remind you,", "Have in view,", "Mind you,"],
  "But let's not get ahead of ourselves": ["Let's not rush", "There is no need to rush", "But wait", "Patience is key", "It's too soon"],
  "Maybe, just maybe,": ["Maybe,", "Perhaps,", "Possibly,", "Perchance,", "Mayhap,"],
  "Rewritten Sentence:": [""],
  "The sentence has been rewritten:": [""]
}
var runningPromises = [];
oc.thread.on("StreamingMessage", async function (data) {
  let sentence = "";
  for await (let chunk of data.chunks) {    
    const { done, newSentence, rest } = buildSentence(sentence, chunk.text);
    sentence = newSentence;
    if (done) {
      sentence = sentence.trim();
      if (phrasesToReplace.some(word => sentence.toLowerCase().includes(word.toLowerCase()))) {
        console.log("\x1B[34m" + "queue with ai at index:", runningPromises.push(getPrompt(sentence)), sentence);
      }
      sentence = rest.replace(/^[.!?\s]+/g, "");
    }
  }
});
oc.thread.on("MessageAdded", async function ({ message }) {    
  for (let index in runningPromises) {
    runningPromises[index].then(res => {      
      message.content = message.content.replace(res.sentence, res.res);
      console.log("\x1B[31m" + "resolved banned at index:", index, "with", res.res);
    });
  }
  await Promise.all(runningPromises);
  runningPromises = []; 
  for (let key in dict)
  {
    message.content = message.content.replaceAll(key, x => dict[key][RandomNum(0,dict[key].length)]);
    message.content = message.content.replaceAll(key.toLowerCase(), x => dict[key][RandomNum(0,dict[key].length)].toLowerCase());
  }  
});
function RandomNum(min, max) {
  return Math.floor(Math.random() * (max - min)) + min;
}
function buildSentence(sentence, chunk) {
  let done = false;
  let rest = "";
  let newSentence = sentence + chunk;

  let endOfSentenceIndex = Math.max(newSentence.lastIndexOf("."), newSentence.lastIndexOf("!"), newSentence.lastIndexOf("?"));
  if (endOfSentenceIndex !== -1) {    
    console.log(newSentence, "at",endOfSentenceIndex, newSentence[endOfSentenceIndex+1], newSentence[endOfSentenceIndex-1], newSentence[endOfSentenceIndex+2], newSentence[endOfSentenceIndex-2])
    if (newSentence[endOfSentenceIndex+1] == "." || newSentence[endOfSentenceIndex-1] == "." ||
        newSentence[endOfSentenceIndex+2] == "." || newSentence[endOfSentenceIndex-2] == ".") {
          console.log(sentence, "at", newSentence[endOfSentenceIndex+1], newSentence[endOfSentenceIndex-1], newSentence[endOfSentenceIndex+2], newSentence[endOfSentenceIndex-2])
          return { done, newSentence, rest }
      }        
    if (sentence[endOfSentenceIndex+1] == '"' || sentence[endOfSentenceIndex+1] == '*')
      endOfSentenceIndex++;
    
    [newSentence, rest] = splitAt(endOfSentenceIndex+1, newSentence);
    newSentence = newSentence.trim();
    done = true;
  }
  return { done, newSentence, rest }
}
function getPrompt(sentence) {
  const phrasesInSentence = phrasesToReplace.filter(word => sentence.toLowerCase().includes(word.toLowerCase()));
  let prompt = `Here is a sentence (in between ---):
---
${sentence}
---
Please rewrite the sentence so none of the following phrases or similiar phrases appear: ["${phrasesInSentence.join('","')}"].
Respond with only the rewritten sentence - nothing more, nothing less.
`;
  return oc.getInstructCompletion({
    instruction: prompt,
    stopSequences: ["\n", ".", "!", "?"]
  }).then(res => { return { sentence, res: res.toString().trim().replace(/^---|---$/g, "").trim() } })
}
const splitAt = (index, xs) => [xs.slice(0, index), xs.slice(index)]