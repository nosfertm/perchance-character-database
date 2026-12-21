(async () => {
  let startingMessages = [
    {
      message: `Wine & Cheese Tasting\n![Amanda](https://i.postimg.cc/VNXBYw2R/116513459-p0-master1200.jpg)\n#Partner: Amanda`
    },
    {
      message: `Morning Hike\n![Annika](https://i.postimg.cc/wvVXmVqR/117908897-p0-master1200.jpg)\n#Partner: Annika`
    },
    {
      message: `Lunch Date\n![Lucia](https://i.postimg.cc/VLNRX3bf/sample-97cc7584b0d3751520e86dbdf4593ea5.jpg)\n#Partner: Lucia`
    },
    {
      message: `Going for a Drive\n![Bonnie](https://i.postimg.cc/Dw3Dvwvq/Bonnie.jpg)\n#Partner: Bonnie`
    },
    {
      message: `Coffee Shop\n![Perla](https://i.postimg.cc/NfPxDp11/116689959-p0-master1200.jpg)\n#Partner: Perla`
    },
    {
      message: `Bakery Date\n![Silvie](https://i.postimg.cc/3xmg4J4z/116484300-p0-master1200.jpg)\n#Partner: Silvie`
    },
    {
      message: `Beach Hangout\n![Nalani](https://i.postimg.cc/CLZC04Fh/117619180-p0-master1200.jpg)\n#Partner: Nalani`
    },
    {
      message: `Cocktail Terrace\n![Mariana](https://i.postimg.cc/D0RX0t22/119791495-p0-master1200.jpg)\n#Partner: Mariana`
    },
    {
      message: `Outdoor Concert\n![Hana](https://i.postimg.cc/0jzS881W/119736119-p0-master1200.jpg)\n#Partner: Hana`
    },
    {
      message: `Beach-side Bar\n![Zuri](https://i.postimg.cc/MZLR9j1h/119846935-p0-master1200.jpg)\n#Partner: Zuri`
    },
    {
      message: `Awkard Dinner\n![Your mom](https://i.postimg.cc/SNw6xzsW/117937718-p0-master1200.jpg)\n#Partner: Your Mom`
    },
    {
      message: `Sushi Date\n![Kathy](https://i.postimg.cc/wT8CyYb4/116957036-p0-master1200.jpg)\n#Partner: Kathy`
    },
    {
      message: `Expensive Bar\n![Emilie](https://i.postimg.cc/fRM1Cjsx/117253303-p0-master1200.jpg)\n#Partner: Emilie`
    },
    {
      message: `Full Moon Dinner\n![Cassy](https://i.postimg.cc/Yq6JQD5r/117365360-p0-master1200.jpg)\n#Partner: Cassy`
    },
    {
      message: `Exclusive Restaurant\n![Tara](https://i.postimg.cc/vZJ0zTTw/117586114-p0-master1200.jpg)\n#Partner: Tara`
    },
  ];
  
  if (oc.thread.messages.length < 1) {
    const listHtml = startingMessages.map(a => {
      // 1. SAFETY: Encode content and fix single quotes to prevent crashes
      const fullContentEncoded = encodeURIComponent(a.message).replace(/'/g, ''');

      // 2. SEARCH LOGIC: Look for '(https' ... ')'
      let buttonLabel = "";
      const startMarker = "(https";
      const endMarker = ")";
      
      const startIndex = a.message.indexOf(startMarker);

      if (startIndex !== -1) {
        const endIndex = a.message.indexOf(endMarker, startIndex);
        if (endIndex !== -1) {
          // IMAGE FOUND: Extract URL and make the button content an <img> tag
          const rawUrl = a.message.substring(startIndex + 1, endIndex); 
          buttonLabel = `<img src="${rawUrl}" style="max-width: 200px; border-radius: 8px; display:block;" alt="Select this story">`;
        }
      }

      // 3. FALLBACK: If no image found, use text preview
      if (!buttonLabel) {
        let textPreview = a.message.length > 30 ? a.message.substring(0, 30) + "..." : a.message;
        textPreview = textPreview.replace(/</g, "&lt;").replace(/>/g, "&gt;"); // Safety
        buttonLabel = `<span>${textPreview}</span>`;
      }

      // 4. RETURN BUTTON
      // The button content is now variable (either an <img> or text)
      // Added 'background:transparent; border:none' to make the image look clean if desired, 
      // or remove those styles to keep the standard button look around the image.
      return `<li style="margin-bottom: 10px;">
        <button 
          onclick="oc.thread.messages.pop(); oc.thread.messages.push({author:'ai', content: decodeURIComponent('${fullContentEncoded}'), expectsReply:false})"
          style="cursor: pointer; padding: 5px;"
          title="Click to start"
        >
          ${buttonLabel}
        </button>
      </li>`;
    }).join("");

    oc.thread.messages.push({
      author: "ai",
      content: `Select A Starting Message:<ol style="list-style: none; padding-left: 0; display: flex; flex-wrap: wrap; gap: 10px;">${listHtml}</ol>`,
      expectsReply: false,
      hiddenFrom: ["ai"],
    });
  }
})();