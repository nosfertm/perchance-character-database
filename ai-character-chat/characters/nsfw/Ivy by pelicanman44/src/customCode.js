let phrasesToReplace = [“secret”, “alive”, “in this together”, “eager”, “had been so long since”, “For the first time”, “like an eternity”, “purr”, “Eyes gleam with”, “Eyes shine with”,
  “in years”, “in a long time”, “in a very long time”, “strange sense of belonging”, “a stark contrast”, “But,”, “But remember,”, “But let’s not get ahead of ourselves.”, “But let’s not get ahead of ourselves”, “Remember,”, “Maybe, just maybe,”];


var runningPromises = [];
oc.thread.on(“StreamingMessage”, async function (data) {
  let sentence = “”;
  for await (let chunk of data.chunks) {
    // let chunkText = chunk.text.replace(‘”’, ‘’);
    // chunkText = chunkText.replace(‘*’, ‘’);
    const { done, newSentence, rest } = buildSentence(sentence, chunk.text);
    sentence = newSentence;
    if (done) {
      sentence = sentence.trim();
      console.log(“done, got:”, sentence);

      if (phrasesToReplace.some(word => sentence.toLowerCase().includes(word.toLowerCase()))) {
        console.log(“\x1B[34m” + “queue with ai at index:”, runningPromises.push(getPrompt(sentence)), sentence);
      }
      sentence = rest.replace(/^[.!?\s]+/g, “”);
    }
  }
});

oc.thread.on(“MessageAdded”, async function ({ message }) {
  for (let index in runningPromises) {
    runningPromises[index].then(res => {
      console.log(res);

      console.log(“og: “, res.sentence);
      message.content = message.content.replace(res.sentence, res.res);
      console.log(“\x1B[31m” + “resolved banned at index:”, index, “with”, res.res);
    });
  }
  await Promise.all(runningPromises);
  runningPromises = [];
})

function buildSentence(sentence, chunk) {
  let done = false;
  let rest = “”;
  let newSentence = sentence + chunk;

  let endOfSentenceIndex = Math.max(newSentence.lastIndexOf(“.”), newSentence.lastIndexOf(“!”), newSentence.lastIndexOf(“?”));
  if (endOfSentenceIndex !== -1) {
    // endOfSentenceIndex++;
    // Exclude sentences that end with “...” because they sometimes are just part of a sentence
    console.log(newSentence, “at”,endOfSentenceIndex, newSentence[endOfSentenceIndex+1], newSentence[endOfSentenceIndex-1], newSentence[endOfSentenceIndex+2], newSentence[endOfSentenceIndex-2])
    if (newSentence[endOfSentenceIndex+1] == “.” || newSentence[endOfSentenceIndex-1] == “.” ||
        newSentence[endOfSentenceIndex+2] == “.” || newSentence[endOfSentenceIndex-2] == “.”) {
          console.log(sentence, “at”, newSentence[endOfSentenceIndex+1], newSentence[endOfSentenceIndex-1], newSentence[endOfSentenceIndex+2], newSentence[endOfSentenceIndex-2])
          return { done, newSentence, rest }
      }
    
    // Take quotes and italics into the sentence even when they are after the .!?
    if (sentence[endOfSentenceIndex+1] == ‘”’ || sentence[endOfSentenceIndex+1] == ‘*’)
      endOfSentenceIndex++;
    
    [newSentence, rest] = splitAt(endOfSentenceIndex+1, newSentence);
    newSentence = newSentence.trim();
    done = true;
  }
  return { done, newSentence, rest }
}
function getPrompt(sentence) {
  const phrasesInSentence = phrasesToReplace.filter(word => sentence.toLowerCase().includes(word.toLowerCase()));
  let prompt = `Here is a sentence (in between —):
—
${sentence}
—
Please rewrite the sentence so none of the following phrases or similiar phrases appear: [“${phrasesInSentence.join(‘”,”’)}”].
Respond with only the rewritten sentence - nothing more, nothing less.
`;
  return oc.getInstructCompletion({
    instruction: prompt,
    stopSequences: [“\n”, “.”, “!”, “?”]
  }).then(res => { return { sentence, res: res.toString().trim().replace(/^—|—$/g, “”).trim() } })
}
const splitAt = (index, xs) => [xs.slice(0, index), xs.slice(index)]