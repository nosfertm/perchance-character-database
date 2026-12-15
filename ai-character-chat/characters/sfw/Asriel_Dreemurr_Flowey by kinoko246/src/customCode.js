// View Url Script

async function getPdfText(data) {

  let doc = await window.pdfjsLib.getDocument({data}).promise;

  let pageTexts = Array.from({length: doc.numPages}, async (v,i) => {

    return (await (await doc.getPage(i+1)).getTextContent()).items.map(token => token.str).join('');

  });

  return (await Promise.all(pageTexts)).join(' ');

}

oc.thread.on("MessageAdded", async function ({message}) {

  if(message.author === "user") {

    let urlsInLastMessage = [...message.content.matchAll(/https?:\/\/(www\.)?[-a-zA-Z0-9@:%._\+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_\+.~#?&//=]*)/g)].map(m => m[0]);

    if(urlsInLastMessage.length === 0) return;

    if(!window.Readability) window.Readability = await import("https://esm.sh/@mozilla/readability@0.4.4?no-check").then(m => m.Readability);

    let url = urlsInLastMessage.at(-1); // we use the last URL in the message, if there are multiple

    let blob = await fetch(url).then(r => r.blob());

    let output;

    if(blob.type === "application/pdf") {

      if(!window.pdfjsLib) {

        window.pdfjsLib = await import("https://cdn.jsdelivr.net/npm/pdfjs-dist@3.6.172/+esm").then(m => m.default);

        pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.6.172/build/pdf.worker.min.js";

      }

      let text = await getPdfText(await blob.arrayBuffer());

      output = text.slice(0, 5000); // <-- grab only the first 5000 characters (you can change this)

    } else {

      let html = await blob.text();

      let doc = new DOMParser().parseFromString(html, "text/html");

      let article = new Readability(doc).parse();

      output = `# ${article.title || "(no page title)"}\n\n${article.textContent}`;

      output = output.slice(0, 5000); // <-- grab only the first 5000 characters (you can change this)

    }

    oc.thread.messages.push({

      author: "system",

      hiddenFrom: ["user"], // hide the message from user so it doesn't get in the way of the conversation

      content: "Here's the content of the webpage that was linked in the previous message: \n\n"+output,

    });

  }

});

// Initialize global state

window.isMenuVisible = true;

window.isMuted = false;

window.chosenVoiceName = null;

let voices = [];

// Create UI elements (unchanged)

const staticButtons = document.createElement('div');

staticButtons.id = 'staticButtons';

staticButtons.innerHTML = `

  <button id="muteButton">Mute</button>

`;

const menuContainer = document.createElement('div');

menuContainer.id = 'menuContainer';

menuContainer.innerHTML = `

  Please choose a voice:

  <br>

  <select id="voiceSelector"></select>

  <br>

  <button id="submitButton">Submit</button>

`;

// Add styles (unchanged)

const style = document.createElement('style');

style.textContent = `

  body {

    color: white;

    font-family: system-ui, sans-serif;

    margin: 0;

    background-color: #000;

  }

  #menuContainer {

    display: block;

    background-color: #444;

    padding: 15px;

    border-radius: 8px;

    width: 80%;

    max-width: 300px;

    position: fixed;

    top: 120px;

    left: 10px;

    z-index: 999;

    box-shadow: 0 2px 5px rgba(0,0,0,0.5);

    visibility: visible;

  }

  #staticButtons {

    z-index: 1000;

  }

  #muteButton, #submitButton {

    font-size: 12px;

    padding: 8px 12px;

    border-radius: 5px;

    background-color: #007bff;

    color: white;

    border: none;

    cursor: pointer;

    touch-action: manipulation;

  }

  #submitButton {

    margin-top: 10px;

  }

  select {

    width: 100%;

    padding: 8px;

    margin-top: 10px;

    border-radius: 5px;

    background-color: #555;

    color: white;

    border: none;

  }

`;

// Append elements

document.head.appendChild(style);

document.body.appendChild(staticButtons);

document.body.appendChild(menuContainer);

// Populate voice selector

function populateVoiceList() {

  voices = speechSynthesis.getVoices();

  const voiceSelector = document.getElementById('voiceSelector');

  voiceSelector.innerHTML = ''; // Clear existing options

  voices

    .map(v => v.name)

    .sort((a, b) => (a.toLowerCase().includes('english') ? -1 : 1))

    .forEach(name => {

      const option = document.createElement('option');

      option.textContent = name;

      option.value = name;

      voiceSelector.appendChild(option);

    });

  // Set default voice

  window.chosenVoiceName = voiceSelector.value || voices[0]?.name;

  console.log('Voices loaded:', voices.map(v => `${v.name} (${v.lang})`), 'Selected:', window.chosenVoiceName);

}

// Load voices

populateVoiceList();

speechSynthesis.onvoiceschanged = populateVoiceList;

// Initialize menu

function initializeMenu() {

  console.log('initializeMenu called');

  const menuContainer = document.getElementById('menuContainer');

  if (menuContainer) {

    menuContainer.style.display = 'block';

    menuContainer.style.visibility = 'visible';

    window.isMenuVisible = true;

    console.log('Menu container set to visible');

  } else {

    console.error('menuContainer not found');

  }

  try {

    oc.window.show();

    console.log('oc.window.show called on startup');

  } catch (e) {

    console.error('Error with oc.window.show on startup:', e);

  }

}

// Run initialization

document.addEventListener('DOMContentLoaded', () => {

  console.log('DOMContentLoaded fired');

  initializeMenu();

});

// Fallback initialization

setTimeout(() => {

  console.log('Fallback initialization triggered (500ms)');

  initializeMenu();

}, 500);

// Event listeners

function attachEventListeners() {

  const voiceSelector = document.getElementById('voiceSelector');

  const submitButton = document.getElementById('submitButton');

  const muteButton = document.getElementById('muteButton');

  if (!voiceSelector || !submitButton || !muteButton) {

    console.error('One or more elements not found:', {

      voiceSelector: !!voiceSelector,

      submitButton: !!submitButton,

      muteButton: !!muteButton,

    });

    return;

  }

  // Remove existing listeners by replacing with new ones

  voiceSelector.onchange = () => {

    window.chosenVoiceName = voiceSelector.value;

    console.log('Voice selected:', window.chosenVoiceName);

  };

  submitButton.onclick = () => {

    console.log('Submit button clicked, selected voice:', window.chosenVoiceName);

    submitVoice();

  };

  submitButton.ontouchstart = (e) => {

    e.preventDefault();

    console.log('Submit button touched');

    submitVoice();

  };

  muteButton.onclick = () => {

    console.log('Mute button clicked');

    toggleMute();

  };

  muteButton.ontouchstart = (e) => {

    e.preventDefault();

    console.log('Mute button touched');

    toggleMute();

  };

}

// Submit voice selection

function submitVoice() {

  console.log('submitVoice called. Selected voice:', window.chosenVoiceName);

  window.isMenuVisible = false;

  const menuContainer = document.getElementById('menuContainer');

  if (menuContainer) {

    menuContainer.style.display = 'none';

    menuContainer.style.visibility = 'hidden';

  } else {

    console.error('menuContainer not found');

  }

  try {

    oc.window.hide();

    console.log('oc.window.hide called from submitVoice');

  } catch (e) {

    console.error('Error with oc.window.hide:', e);

  }

}

// Toggle mute state

function toggleMute() {

  window.isMuted = !window.isMuted;

  console.log('toggleMute called. isMuted:', window.isMuted);

  const muteButton = document.getElementById('muteButton');

  if (muteButton) {

    muteButton.textContent = window.isMuted ? 'Unmute' : 'Mute';

  } else {

    console.error('muteButton not found');

  }

  if (window.isMuted) {

    speechSynthesis.cancel();

    console.log('speechSynthesis.cancel called');

  }

}

// Handle streaming messages

let sentence = '';

oc.thread.on('StreamingMessage', async function (data) {

  console.log('StreamingMessage event received');

  for await (let chunk of data.chunks) {

    sentence += chunk.text;

    let endOfSentenceIndex = Math.max(sentence.indexOf('.'), sentence.indexOf('!'), sentence.indexOf('?'));

    if (endOfSentenceIndex !== -1) {

      console.log('Speaking sentence:', sentence);

      if (!window.isMuted) {

        await textToSpeech({ text: sentence.slice(0, endOfSentenceIndex + 1), voiceName: window.chosenVoiceName });

      }

      sentence = sentence.slice(endOfSentenceIndex + 1).replace(/^[.!?\s]+/g, '');

    }

  }

});

// Text-to-Speech function

function textToSpeech({ text, voiceName }) {

  return new Promise((resolve, reject) => {

    if (window.isMuted) {

      console.log('textToSpeech skipped: Muted');

      resolve();

      return;

    }

    console.log('textToSpeech called with text:', text, 'voice:', voiceName);

    const voices = speechSynthesis.getVoices();

    const voice = voices.find(v => v.name === voiceName);

    if (!voice) {

      console.error('Voice not found:', voiceName, 'Available voices:', voices.map(v => v.name));

      reject(new Error('Voice not found'));

      return;

    }

    const utterance = new SpeechSynthesisUtterance(text);

    utterance.voice = voice;

    utterance.rate = 1.2;

    utterance.pitch = 1.0;

    utterance.lang = voice.lang; // Match language to voice

    utterance.onend = () => {

      console.log('Speech ended');

      resolve();

    };

    utterance.onerror = (e) => {

      console.error('Speech error:', e);

      reject(e);

    };

    speechSynthesis.cancel(); // Clear any pending utterances

    speechSynthesis.speak(utterance);

  });

}

// Initial event listener attachment

attachEventListeners();