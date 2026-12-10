oc.thread.on("MessageAdded", async ({message}) => {
  if (message.author == "user") {
    if (/^\/q\d+?/g.test(message.content)) {
      let [match, num] = [...message.content.matchAll(/^\/q(\d+?)\s/g)][0]
      console.log(num);
      message.content = message.content.replace(/^\/q(\d+?)\s/g, '');
      message.customData.numQuestion = num;
    }
    if (/^\/a\d+?/g.test(message.content)) {
      let [match, num] = [...message.content.matchAll(/^\/a(\d+?)\s/g)][0]
      console.log(num);
      message.content = message.content.replace(/^\/a(\d+?)\s/g, '');
      message.customData.numAnswers = num;
    }
  }
  if (message.author == "ai") {
    oc.thread.messages = oc.thread.messages.map((a,i,arr) => {
      if (i > arr.length - 3) return a
      if (a.customData.numQuestion) {
        delete a.customData.numQuestion
      }
      if (a.customData.numAnswers) {
        delete a.customData.numAnswers
      }
      return a
    })
  }
})

oc.messageRenderingPipeline.push(({message,reader}) => {
  if (reader == "user") {
  	switch (message.author) {
      case "user":
      case "system":
        message.avatar.size = 0
      default:
        message.wrapperStyle = `font-family: "Ubuntu Mono", monospace;
        border: 2px solid transparent;
        background: linear-gradient(135deg, rgb(0 0 0 / 0.6), rgb(0 0 0/ 0.6)) padding-box, linear-gradient(70deg, hsl(308 28% 24% / 0.7), hsl(187 84% 42% / 0.7), hsl(280 91% 32% / 0.7)) border-box;
        color: white;
        font-size: 1em;
        border-radius: 0.2em;
        padding: 0.75rem;
        max-width: 900px;
        margin: 1rem auto;
        `
        break;
    }
  }
  if (reader == "ai") {
    if (message.customData?.numQuestion) {
      message.content = message.content + ` Reply with ${message.customData.numQuestion} question(s) in an ordered list.`;
    }
    if (message.customData?.numAnswers) {
      message.content = message.content + ` Reply with ${message.customData.numAnswers} answer(s) in an ordered list.`;
    }
  }
})

/*

Accessing the Notepad
- Send `/np` or `/notepad` to open the window.
- Click the red `x` to close it. 
  If not yet saved, it would prompt you to save and not hide the window.


Creating a Custom New Notepad
1. Specify the notepad name
2. Add content to the textarea
3. Click 'Save'
4. Navigate to your notepad from the dropdown.

*/

window.NotepadCC = {
  toggleDarkMode: function () {
    window.isDarkMode = !JSON.parse(window.isDarkMode);
    if (isDarkMode) {
      window.DarkReader.enable();
      darkModeBtn.innerHTML = '<i class="sun icon"></i>';
    } else {
      window.DarkReader.disable();
      darkModeBtn.innerHTML = '<i class="moon icon"></i>';
    }
    oc.thread.customData.darkmode = window.isDarkMode;
  },
  deleteNotepad: function () {
    if (notepadSelect.value == "default") return;
    let status = document.getElementById("status");
    delete oc.thread.customData.notepads[notepadSelect.value];
    status.innerHTML = `Deleted '${notepadSelect.value}'.`;
    setTimeout(() => (status.innerHTML = ``), 1000);
    window.NotepadCC.populateNotepadSelect();
    window.NotepadCC.changeNotepad();
  },
  changeNotepad: function () {
    let status = document.getElementById("status");
    if (
      window.savedRecently ||
      oc.thread.customData.notepads[notepadSelect.value] == notepad.value
    ) {
      if (!oc.thread.customData.notepadSelect)
        oc.thread.customData.notepadSelect = notepadSelect.value;
      oc.thread.customData.notepadSelect = notepadSelect.value;
      notepad.value = oc.thread.customData.notepads[notepadSelect.value];
    } else {
      status.innerHTML = `Changes aren't saved.`;
      window.NotepadCC.populateNotepadSelect();
      setTimeout(() => (status.innerHTML = ``), 1000);
    }
  },
  populateNotepadSelect: function () {
    notepadSelect.innerHTML = Object.keys(oc.thread.customData.notepads)
      .map((a) =>
        oc.thread.customData.notepadSelect == a
          ? `<option selected>${a}</option>`
          : `<option>${a}</option>`
      )
      .join("");
  },
  notepadSaveToCustomData: async function () {
    let status = document.getElementById("status");
    let text = document.getElementById("notepad").value;
    let nId = document.getElementById("notepadSelect").value;
    let notepads = oc.thread.customData.notepads;
    if (
      newNotepadId.value.trim() != "" &&
      !Object.keys(notepads).includes(newNotepadId.value.trim())
    )
      nId = newNotepadId.value.trim();
    if (!notepads[nId]) notepads[nId] = "";
    notepads[nId] = text;
    window.savedRecently = true;
    status.innerHTML = `Saved.`;
    setTimeout(() => (status.innerHTML = ``), 1000);
    oc.thread.customData.notepads = notepads;
    window.NotepadCC.populateNotepadSelect();
    window.NotepadCC.changeNotepad();
    newNotepadId.value = "";
  },
  checkIfSavedRecently: async function () {
    let status = document.getElementById("status");
    if (
      window.savedRecently ||
      oc.thread.customData.notepads[notepadSelect.value] == notepad.value
    ) {
      oc.window.hide();
    } else {
      status.innerHTML = `Changes aren't saved.`;
      setTimeout(() => (status.innerHTML = ``), 1000);
    }
  },
  setWindowHTML: async function () {
    document.body.innerHTML = `<main class="ui" style="padding: 1em">
    <section class="ui segment" style="margin: auto">
      <h1>Notepad</h1>
      <span class="ui label top right attached basic" style="border: none" id="status"></span>
      <div class="ui form">
        <div class="ui inline fields">
          <div class="ui field">
            <select class="ui dropdown" id="notepadSelect" onchange="window.NotepadCC.changeNotepad()">
              <option>default</option>
            </select>
            <input id="newNotepadId" placeholder="Custom Notepad Name"/>
          </div>
          <div class="ui" style="display: flex; gap:0.2em;">
            <button class="ui button" onclick="window.NotepadCC.notepadSaveToCustomData()">Save</button>
            <button class="ui button" onclick="window.NotepadCC.deleteNotepad()">Delete</button>
            <button class="ui button icon" title="Toggle Dark Mode" onclick="window.NotepadCC.toggleDarkMode()" id="darkModeBtn"><i class="moon icon"></i></button>
            <button class="ui button red icon" onclick="window.NotepadCC.checkIfSavedRecently()"><i class="close icon"></i></button>
          </div>
        </div>
      </div>
      <div class="ui form">
        <div class="ui field">
          <textarea rows class="ui" id="notepad" oninput="window.savedRecently = false"></textarea>
        </div>
      </div>
    </section>
  </main>


  <style>
  :root {
    color-scheme: light dark;
      font-family: monospace;
  }
    textarea {
        display: block;
        width: 100%;
        font-family: monospace;
        font-size: 0.8em !important;
        max-width: 100%;
        field-sizing: content;
        min-height: 3lh;
        height: 10lh;
        max-height: calc(100dvh - 200px);
      }
  </style>
  `;
    if (!window.SemanticUI_JQuery_DarkReader_Imports) {
      
      let jquery = document.createElement("script");
      jquery.src = "https://code.jquery.com/jquery-3.7.1.min.js";
      document.head.appendChild(jquery);
      let semanticJS = document.createElement("script");
      semanticJS.src =
        "https://cdn.jsdelivr.net/npm/semantic-ui@2.5.0/dist/semantic.min.js";
      semanticJS.onload = function () {
        let customScript = document.createElement("script");
        customScript.innerHTML = `
        $('.ui.dropdown').dropdown();
        `
        document.body.append(customScript);
      }
      document.head.appendChild(semanticJS);
      let semanticCSS = document.createElement("link");
      semanticCSS.rel = 'stylesheet'
      semanticCSS.href = "https://cdn.jsdelivr.net/npm/semantic-ui@2.5.0/dist/semantic.min.css";
      document.head.appendChild(semanticCSS);
      let darkreader = document.createElement("script");
      darkreader.src =
        "https://cdn.jsdelivr.net/npm/darkreader@4.9.105/darkreader.min.js";
      darkreader.onload = function () {
        DarkReader.setFetchMethod(window.fetch);
        if (!oc.character.customData.darkmode)
          oc.character.customData.darkmode = true;
        window.isDarkMode = oc.character.customData.darkmode;
        if (isDarkMode) {
          window.DarkReader.enable();
          darkModeBtn.innerHTML = '<i class="sun icon"></i>';
        } else {
          window.DarkReader.disable();
          darkModeBtn.innerHTML = '<i class="moon icon"></i>';
        }
      };
      document.head.appendChild(darkreader);
      
      window.SemanticUI_JQuery_DarkReader_Imports = true;
    } else {
      $('.ui.dropdown').dropdown();
    }
    
  },
};

oc.thread.on("MessageAdded", async ({ message }) => {
  // Open window if user sends `/notepad` or `/np`.
  let m = message;
  if (
    m.author == "user" &&
    ["/notepad", "/np"].find((a) => m.content.startsWith(a))
  ) {
    await window.NotepadCC.setWindowHTML();
    oc.window.show();
    m.expectsReply = false;

    if (!oc.thread.customData.notepads)
      oc.thread.customData.notepads = { default: "" };
    window.savedRecently = true;
    window.NotepadCC.populateNotepadSelect();
    window.NotepadCC.changeNotepad();
    setTimeout(() => oc.thread.messages.pop(), 10);
  }
});
oc.window.hide(); // Hide window if loading the thread for first time.

window.AvatarChangerCC = {
  /* 
  Accessing the Avatar Changer
  - Send `/ac` or `/avatars` to open the window.
  - Click the red `x` to close it. 

  Adding a New Avatar
  1. Click 'Add' button
  2. Enter the Image URL/Data URL of the Avatar
  3. Confirm the image with the preview.
  4. Click Add.

  Switching to a New Avatar
  1. Click Switch on Avatar Card.

  Deleting Avatar
  1. Click Delete on the Avatar Card.
  2. Confirm Deletion.
  */
  toggleDarkMode: function () {
    let isDarkMode = !JSON.parse(oc.thread.customData.darkmode);
    if (isDarkMode) {
      window.DarkReader.enable();
      darkModeBtn.innerHTML = '<i class="sun icon"></i>';
    } else {
      window.DarkReader.disable();
      darkModeBtn.innerHTML = '<i class="moon icon"></i>';
    }
    oc.thread.customData.darkmode = isDarkMode;
  },
  showAddModal: function () {
    $(addAvatarModal)
      .modal({
        closable: false,
      })
      .modal("show");
  },
  closeAddModal: function () {
    $(addAvatarModal).modal("hide");
  },
  arrangeElement: function (direction, el) {
    // Get the clicked button element
    let item = el;
    let avatars = oc.character.customData.AvatarChangerCC;
    let src = el.querySelector("img").src;
    let currIndex = avatars.findIndex((a) => a == src);

    // Find parent element of item to be moved
    let parent = el.parentElement;
    if (direction === "up") {
      // Get the previous sibling
      let prevSibling = item.previousElementSibling;
      if (prevSibling) {
        // Insert the category before its previous sibling to move it up
        parent.insertBefore(item, prevSibling);
        avatars.splice(currIndex - 1, 0, avatars.splice(currIndex, 1)[0]);
        oc.character.customData.AvatarChangerCC = avatars;
      }
    } else if (direction === "down") {
      // Get the next sibling
      let nextSibling = item.nextElementSibling;
      if (nextSibling) {
        // Insert the category after its next sibling to move it down
        parent.insertBefore(item, nextSibling.nextElementSibling);
        avatars.splice(currIndex + 1, 0, avatars.splice(currIndex, 1)[0]);
        oc.character.customData.AvatarChangerCC = avatars;
      }
    }
  },
  addAvatar: function () {
    let src = document.getElementById("avatarInput");
    let preview = document.getElementById("preview");
    let newimg = src.value.trim();
    if (newimg == "") return;
    if (oc.character.customData.AvatarChangerCC.includes(newimg)) return;
    oc.character.customData.AvatarChangerCC.push(newimg);
    document.getElementById("avatarInput").value = "";
    preview.src = "https://placehold.co/512?text=Avatar";
    this.displayAvatars();
  },
  clearAvatars: function () {
    let avatars = document.getElementById("avatars");
    while (avatars.hasChildNodes()) {
      if (avatars.firstChild.id == "add-avatar") break;
      avatars.removeChild(avatars.firstChild);
    }
  },
  displayAvatars: function () {
    this.clearAvatars();
    for (let src of oc.character.customData.AvatarChangerCC) {
      let avatarInput = document
        .getElementById("avatars")
        .querySelector("[data-add]");
      let avatar = document.createElement("div");
      avatar.className = "ui card";
      avatar.innerHTML = `
      <div class="ui image">
        <img src="${src}">
      </div>
      <div class="ui bottom attached buttons">
        <button class="ui primary button" onclick="window.AvatarChangerCC.changeAvatar(this)"><i class="sync icon"></i>Switch</button>
        <button class="ui red button" style="margin-right: 0;" onclick="window.AvatarChangerCC.deleteAvatar(this)"><i class="close icon"></i>Delete</button>
        <button class="ui button icon" onclick="window.AvatarChangerCC.arrangeElement('up', this.parentElement.parentElement)"><i class="chevron up icon"></i></button>
        <button class="ui button icon" onclick="window.AvatarChangerCC.arrangeElement('down', this.parentElement.parentElement)"><i class="chevron down icon"></i></button>
      </div>`;
      avatarInput.insertAdjacentElement("beforebegin", avatar);
    }
  },
  deleteAvatar: function (el) {
    $.modal("confirm", {
      title: "Delete Avatar?",
      handler: function (choice) {
        if (choice) {
          let src = el.parentElement.parentElement.querySelector("img").src;
          oc.character.customData.AvatarChangerCC =
            oc.character.customData.AvatarChangerCC.filter((a) => a != src);
          window.AvatarChangerCC.displayAvatars();
        }
      },
    });
  },
  changeAvatar: function (el) {
    let src = el.parentElement.parentElement.querySelector("img").src;
    oc.character.avatar.url = src;
    this.displayAvatars();
  },
  setWindowHTML: async function () {
    document.body.innerHTML = `<main class="ui" style="padding: 1em; text-align: middle;">
  <section class="ui segment" style="margin: auto">
    <h1 class="ui header">Avatar Changer</h1>
    <div class="ui top right attached basic label" style="border: none; background: none;">
      <button class="ui button icon" style="margin-right: 0;"  title="Toggle Dark Mode" onclick="window.AvatarChangerCC.toggleDarkMode()" id="darkModeBtn"><i class="moon icon"></i></button>
      <button class="ui button red icon" style="margin-right: 0;" onclick="oc.window.hide()"><i class="close icon"></i></button>
    </div>
    <div id="avatars" class="ui cards centered">
      <div id="add-avatar" data-add class="ui card">
        <div class="image">
          <img src="https://placehold.co/512?text=Avatar">
        </div>
        <button class="ui green button" onclick="window.AvatarChangerCC.showAddModal()" style="margin: 0;"><i class="plus icon"></i> Add</button>
      </div>
    </div>
  </section>
  <section id="addAvatarModal" class="ui segment modal">
    <div class="ui form">
      <div class="field">
        <label>Image Input</label>
        <input id="avatarInput" onchange="document.getElementById('preview').src = this.value.trim()">
      </div>
      <div class="field">
        <div class="ui large image">
          <img id="preview" src="https://placehold.co/512?text=Avatar">
        </div>
      </div>
      <div class="field">
        <button class="ui green button" onclick="window.AvatarChangerCC.addAvatar(), window.AvatarChangerCC.closeAddModal()"><i class="add icon"></i>Add</button>
        <button class="ui red button" onclick="window.AvatarChangerCC.closeAddModal()"><i class="close icon"></i>Close</button>
      </div>
    </div>
  </section>
</main>

<style>
:root {
  color-scheme: light dark;
  font-family: monospace;
}
  body { text-align: middle;}
</style>
  `;
    if (!window.SemanticUI_JQuery_DarkReader_Imports) {
      let jquery = document.createElement("script");
      jquery.src =
        "https://cdn.jsdelivr.net/npm/jquery@3.7.1/dist/jquery.min.js";
      document.head.appendChild(jquery);
      jquery.onload = function() {
        let semanticJS = document.createElement("script");
        semanticJS.src =
          "https://cdn.jsdelivr.net/npm/fomantic-ui@2.9.4/dist/semantic.min.js";
        document.head.appendChild(semanticJS);
      }
      let semanticCSS = document.createElement("link");
      semanticCSS.rel = "stylesheet";
      semanticCSS.href =
        "https://cdn.jsdelivr.net/npm/semantic-ui@2.5.0/dist/semantic.min.css";
      document.head.appendChild(semanticCSS);
      semanticCSS.onload = function() {
        let darkreader = document.createElement("script");
        darkreader.src =
          "https://cdn.jsdelivr.net/npm/darkreader@4.9.58/darkreader.min.js";
        darkreader.onload = function () {
          DarkReader.setFetchMethod(window.fetch);
          if (!oc.thread.customData.darkmode)
            oc.thread.customData.darkmode = false;
          let isDarkMode = oc.thread.customData.darkmode;
          if (isDarkMode) {
            window.DarkReader.enable();
            darkModeBtn.innerHTML = '<i class="sun icon"></i>';
          } else {
            window.DarkReader.disable();
            darkModeBtn.innerHTML = '<i class="moon icon"></i>';
          }
        };
        document.head.appendChild(darkreader);
      }
      window.SemanticUI_JQuery_DarkReader_Imports = true;
    }
  },
};

oc.thread.on("MessageAdded", async ({ message }) => {
  // Open window if user sends `/notepad` or `/np`.
  let m = message;
  if (
    m.author == "user" &&
    ["/avatars", "/ac"].find((a) => m.content.startsWith(a))
  ) {
    await window.AvatarChangerCC.setWindowHTML();
    oc.window.show();
    m.expectsReply = false;
    let includeInShareLink = true
    if (
      !oc.character.customData.AvatarChangerCC
    ) {
      if (oc.character.customData.PUBLIC?.AvatarChangerCC) {
      	oc.character.customData.AvatarChangerCC = oc.character.customData.PUBLIC.AvatarChangerCC
      } else {
      	oc.character.customData.AvatarChangerCC = [];
        if (oc.character.avatar.url.trim() != "") {
          oc.character.customData.AvatarChangerCC.push(oc.character.avatar.url);
      	}
      }
    }
    if (includeInShareLink) {
      oc.character.customData.PUBLIC = { AvatarChangerCC: oc.character.customData.AvatarChangerCC}
    } else {
      oc.character.customData.PUBLIC = {}
    }
    window.AvatarChangerCC.displayAvatars();
    setTimeout(() => oc.thread.messages.pop(), 10);
  }
});
oc.window.hide(); // Hide window if loading the thread for first time.