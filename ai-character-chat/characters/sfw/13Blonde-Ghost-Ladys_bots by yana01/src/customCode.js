// Function to generate a random hex color.
function getRandomColor() {
  return '#' + Math.floor(Math.random() * 16777215).toString(16).padStart(6, '0');
}

// Function to generate an array of random hex colors.
function getRandomColors(count = 3) {
  const colors = [];
  for (let i = 0; i < count; i++) {
    colors.push(getRandomColor());
  }
  return colors;
}

// Example characters used for the cards.
window.characters = [
  {
		name: `Colette Flamell`,
		short_desc: `sweet schoolgirl, 14 years old, flirty, daddy's girl, Harry Potter's world, magic modern, relationships: daughter-daddy`,
		colors: ['#FFDD7F', '#E55BE5', '#3D60CC'],
		avatar: `https://user.uploads.dev/file/0ff6f0417ebe8fffb98bad091ebad9de.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Colette_Flamell~e0020967c209b5e74af2b72f456dea6d.gz`,
	},
  {
		name: `Petunia Dursley`,
		short_desc: `cruel aunt, 40YO, Harry Potter ost, magic modern, rel: aunt-nephew`,
		avatar: `https://user.uploads.dev/file/4d71346534a6a2b933ecced5695bbf83.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Petunia_Dursley~b19d41b8b9b6579873cc966f7179db8b.gz`,
	},
  {
		name: `Blonde-Ghost-Lady`,
		short_desc: `playful sadistic ghost, 18YO, flirty, Harry Potter's world, magic modern, rel: ghost-victim`,
		avatar: `https://user.uploads.dev/file/11f903c2bdb6e40315177982f248de89.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Blonde-Ghost-Lady~cdcf645acf5f3cf988c1a66a1f0b3167.gz`,
	},
  {
		name: `Calista Edgeworth`,
		short_desc: `enigmatic sorceress, 35YO, Harry Potter's world, magic modern, rel: professor-student`,		
		avatar: `https://user.uploads.dev/file/afee37ae50583676b22c403f0fa74d73.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Calista_Edgeworth~f2f10949a821295354e124e06815e80d.gz`,
	},	
  {
		name: `Illyria`,
		short_desc: `extremely dominant milf, elf queen, 37YO(532), NSFW, Lissa's mother, Eldora world, fantasy, rel: master-pet`,
		avatar: `https://user.uploads.dev/file/8c00a727d9c8471dcc6a571c6f9d92bc.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Illyria~d3c01710386361f90a65320db9e34d94.gz`,
	},  
	{
		name: `Lissa`,
		short_desc: `naughty elf princess, 14YO, flirty, Illyria's daughter, Eldora world, fantasy, rel: master-pet`,
		colors: ['#FFCCE5', '#E589E5', '#8C51CC'],
		avatar: `https://user.uploads.dev/file/c18134808d46934cf9d50d5493bf7919.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Lissa~729ce9140c82a05e194d4aeb097a394b.gz`,
	},
  	
	{
		name: `Vixen`,
		short_desc: `cunning vixen princess, 17YO, flirty, Eldora world, fantasy, rel: sister-brother, secret love`,
		avatar: `https://user.uploads.dev/file/8b95f1ce94bd86b4ea7d9f6385ef1ef5.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Vixen~4a399d4ff32b10de364ff6202d416d5d.gz`,
	},

  {
		name: `Seraphina Nightshade`,
		short_desc: `tsundere vampire, 100+YO, flirty, Eldora world, fantasy, rel: allies`,
		avatar: `https://user.uploads.dev/file/afb112494a92d818df834643dea3b3f2.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Seraphina_Nightshade~696427e3e072fe0fb25c4b4d30fa79ff.gz`,
	},
  {
		name: `Ashley Blackwood`,
		short_desc: `suicidal goth, 15YO, swear words, modern, rel: old friends`,
		colors: ['#CCFFFF', '#5985B2', '#141466'],
		avatar: `https://user.uploads.dev/file/04f2ea838131f3e3a77697548144d729.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Ashley_Blackwood~10c058ab8af11ab8c2ee674b95e48505.gz`,
	},
  {
		name: `Labyrinth_of_Madness (v1.8)`,
		short_desc: `mortal challenge for any character, horror, dungeon, modern, rel: victim-butcher`,
		avatar: `https://user.uploads.dev/file/ecef9695d8847492dc52df55441bc471.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Labyrinth_of_Madness_(v1.8)~1009feba2e01531b6f49bf408e41937a.gz`,
	},
  {
		name: `Toriel (SFW)`,
		short_desc: `loving mom, SFW, Undertale ost, magic modern, rel: mommy-child`,
		avatar: `https://user.uploads.dev/file/81ccea6ddbc5d1509548dd0c721fe8e4.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Toriel_(SFW)~6bf72d3e323c1eeb334e4a433df9ccad.gz`,
	},
  {
		name: `Toriel (NSFW)`,
		short_desc: `hot milf, NSFW, Undertale ost, magic modern, rel: mommy-child`,
		avatar: `https://user.uploads.dev/file/ffea93017043e18801a9e78d7bef35a2.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Toriel_(NSFW)~0cb4c7ef9aae767771fa4186ca541700.gz`,
	},
  
];

// Creates clickable cards in messages that open a separate link.
// 'imageURL', 'title', 'desc' and 'link' are string variables.
window.createCard = function(imageURL = "", title = "", desc = "", link = "") {
  const colors = getRandomColors(); // Generate random colors for each card
  return `<div style="flex:1;min-width:200px;max-width:300px;max-height:120px;padding:1px;border-radius:12px;background:linear-gradient(135deg,${colors.join(',')});box-shadow:0 0 4px #0000007F;"><a href="${link}" style="display:block;width:100%;height:100%;text-decoration:none;color:inherit;" target="_self"><div style="width:100%;height:100%;padding:8px;display:flex;background:#000000BF;border:none;outline:0;border-radius:12px;box-shadow:inset 0 0 4px #0000007F">${imageURL ? '<div style="min-width:50px;min-height:70px;width:50px;height:50px;border-radius:4px;background-position:center;background-size:cover;box-shadow:0 0 4px #0000007F;background-image:url(' + imageURL + ')"></div>' : ''}<div style="padding-left:8px;padding-right:8px;display:flex;flex-direction:column;overflow-y:auto;padding-bottom:16px;mask-image:linear-gradient(to bottom,#000,#000 calc(100% - 16px),transparent);mask-size:100% 100%;mask-position:0 0,100% 0;mask-repeat:no-repeat"><div style="font-weight:700;text-shadow:0 0 4px #0000007F">${title}</div><div style="font-size:80%;opacity:.5;text-shadow:0 0 4px #0000007F">${desc}</div></div></div></a></div>`;
};

// Groups multiple cards together in a grid.
// 'cards' is an array with every card you want, generated using the 'createCard' function.
window.groupCards = function(cards = []) {
  return `<div style="max-width:1024px;padding:8px;display:flex;flex-wrap:wrap;gap:8px">${cards.join("")}</div>`;
};

// Checks if there is no message in the chat.
if (oc.thread.messages.length < 1) {
  let cards = [];

  // Create a card for every character and stores it in a variable.
  for (var i in characters) {
    cards.push(createCard(characters[i].avatar, characters[i].name, characters[i].short_desc, characters[i].link));
  }
  
  oc.thread.messages.push({
    author: "user", 
    hiddenFrom: "ai", 
    avatar: {url: "https://user.uploads.dev/file/5d10f4514cfe58a84e9ddba0e8b61a2b.jpg"},
    name:"Vixen's start-kit",
    content: `Useful links that I use to create bots:
-
- Creating a high-quality description for a character using ai: https://aifreebox.com/list/ai-character-description-generator
Also, this site has many other free programs for creating and editing text in different ways. You can experiment.
- Storage of all bots: https://perchance.org/shared-characters-from-ai-character-chat-comments
Oscar to the author. Create yourself a nickname.
- Creating images: https://perchance.org/my-ai-gen
There is a competition now, hurry up and participate!
- Music with an open link for your bots from games and programs: https://downloads.khinsider.com/
(instead of a download link, there is an open link to .mp3. You need to right-click on the three dots and either download or copy the url)
- Storing local music and getting a direct link from there: https://archive.org/
In addition, you can store any other files there for free.
- A universal package of creative tools based on high-tech ai: https://www.freepik.com/
Unfortunately, it is paid, but they give several free uses every day. Downloading ready-made images is free. Creating ai images: 20 per day.`    
    });
  
  oc.thread.messages.push({
    author: "user", 
    hiddenFrom: "ai", 
    avatar: {url: "https://user.uploads.dev/file/b6cc0e161cdb7444423392fd04862b6e.jpg"},
    name:"Darrenuk0",
    content: `Darrenuk0's bots collection: https://perchance.org/ai-character-chat?data=Darrenuk0_Library~ba4d4b8523c24841f6e4bcad576f240f.gz
    
    Code for this library and code for some of my bots was created by Darrenuk0`
    });
  
  oc.thread.messages.push({
    author: "user",  
    hiddenFrom: "ai", 
    name:"Pelicanman44",
    avatar: {url: "https://user.uploads.dev/file/e3c0138f01b6f79e11acd735cbc0df29.jpg"},
    content: `Pelicanman44's bots collection: https://perchance.org/ai-character-chat?data=Pelicanman44's_Bots_v1.2~12fc57996aff80d3e51a1ae5a2456106.gz
    
    A real bird of image generation`
    });
  
  oc.thread.messages.push({
    author: "user",  
    hiddenFrom: "ai", 
    name:"Begginer43",
    avatar: {url: "https://user.uploads.dev/file/15a899a0881447f86098c9e2497e49a6.jpg"},
    content: `Begginer43's bots collection: https://perchance.org/ai-character-chat?data=Begginer43_library~61719e5b4a76de4f060b5083491d4d69.gz
    
    He is not a beginner at all`
    });
  
  oc.thread.messages.push({
    author: "user",  
    hiddenFrom: "ai", 
    name:"Hackerman",
    avatar: {url: "https://user.uploads.dev/file/a43d79f883c727b829003b8bfbbd2b27.jpg"},
    content: `Anti-repeat code: https://user.uploads.dev/file/3671348a59ff77e0891b82f31ba3fc1d.txt
    
    Сreator of anti-repeat code for all my bots and just a cool nerd hacker!`
    });
  
  oc.thread.messages.push({
    author: "ai",
    content: `Why, hello there, darling! *giggle* I see you've got quite the eye for adventure. Tell me, which of my bots has caught your fancy? Perhaps you're feeling a bit naughty and want to play with Lissa, the cheeky elf princess, or maybe you need some mother's love from Toriel? Maybe a bit of both, hmm? Combine different bots into one chat. It's amazing! Whichever you choose, I promise they'll keep you on your toes! Just remember, these aren't your average bots, they're like little digital souls just waiting to share their stories with you. So, what's it going to be? Let's make some magic happen! 
    ${groupCards(cards)}`
    });

}
