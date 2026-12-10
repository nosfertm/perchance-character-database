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
		name: `Blonde-Ghost-Lady Library📕`,

		short_desc: `Blonde-Ghost-Lady's Library`,
		avatar: `https://user-uploads.perchance.org/file/bc85c1a941da56116dc052ced4115179.gif`,
		link: `https://perchance.org/ai-character-chat?data=(1.1)Blonde-Ghost-Lady's_bots~9baefb68c01f70c9a6cd2a7be7b42a27.gz`,
	},
  {
		name: `pelicanman44 Library📘`,
		short_desc: `Pelicanman44 Library`,
		avatar: `https://user-uploads.perchance.org/file/a7d04a6fc38ffd237d7b3b187fac062f.gif`,
		link: `https://perchance.org/ai-character-chat?data=Pelicanman44's_Bots~bbb9b9c86584e1e3cbb453d2a5c333b3.gz`,
	},
  
  
  
	{
		name: `School Of Sex`,
		short_desc: `NSFW, JavaScript, auto righting story that doesn't require you're input`,
		colors: ['#CCFFFF', '#5985B2', '#141466'],
		avatar: `https://user-uploads.perchance.org/file/71adde8d93b25640206ced5209be7ea0.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Story_Book_School_of_sex~456496a26437688f84a60a53e7767755.gz`,
	},
    {
		name: `A,N,N,A`,
		short_desc: `Advanced Neural Network Assistant`,
		colors: ['#FFDD7F', '#E55BE5', '#3D60CC'],
		avatar: `https://user-uploads.perchance.org/file/f2e33f1a1862a696b37ab41f7467c2f8.webp `,
		link: `https://perchance.org/ai-character-chat?data=ANNA~8d1d20ad3ccc453a58ef073966ef3f7c.gz`,
	},
	{
		name: `Sex Slave To The Orc's`,
		short_desc: `NSFW, Kidnapped and used as a breeder by orks`,
		colors: ['#CCFFFF', '#5985B2', '#141466'],
		avatar: `https://user-uploads.perchance.org/file/2662bce1ecd3aead9733505c81e8b9b9.webp`,
		link: `https://perchance.org/ai-character-chat?data=Orc's_(blonde-ghost-lady_edit)~7eaf54a2dfdad98e00a9b0afc977d839.gz's_(blonde-ghost-lady_edit)~0e7f01c17ee767ec01bc8d5e55262c79.gz`,
	},
	{
		name: `The Last Silver Saint`,
		short_desc: `SFW, A story of a vampire hunter`,
		colors: ['#FFCCE5', '#E589E5', '#8C51CC'],
		avatar: `https://user-uploads.perchance.org/file/f367254b108df731623fde8923b0cda3.webp`,
		link: `https://perchance.org/ai-character-chat?data=Jean-François~d8fb049dc93a150d23363e3b78521e5c.gz`,
	},
	{
		name: `Sister's simp`,
		short_desc: `NSFW, Your sister has made you her playnthing`,
		avatar: `https://user-uploads.perchance.org/file/ae14c96793454dbb60fa1342681c61cc.jpg `,
		link: `https://perchance.org/ai-character-chat?data=Sophie_(sister)~84536987b3968ed677a5c87e9fa7127c.gz`,
	},
  	
	{
		name: `Slave Of Mine`,
		short_desc: `NSFW, Rpg world. You aquire a slave girl`,
		avatar: `https://user-uploads.perchance.org/file/22d1d47459fa25bc0c8bfc0678d32ebb.webp`,
		link: `https://perchance.org/ai-character-chat?data=Rpg_Adventure_(Slave_of_mine)~6a77779e55b44770132bd20104f29bf7.gz`,
	},
  {
		name: `Clown`,
		short_desc: `SFW, You're girlfriend is a demon clown that needs you to terrify the town`,
		avatar: `https://user-uploads.perchance.org/file/0779bc5548f5fc26b7a6cbf6b591fca4.webp`,
		link: `https://perchance.org/ai-character-chat?data=Clown~e91e1b71ec09d8eb4ae0cfaa75aee453.gz`,
	},
  {
		name: `Daddy's Lessons In Love`,
		short_desc: `NSFW, Insest, your daughter if definitely +18 wants you to teach her the way if love.`,
		avatar: `https://user-uploads.perchance.org/file/57428e43b4db3e8933ae4d2056da8b00.webp`,
		link: `https://perchance.org/ai-character-chat?data=Lisa~80cdbf467c01d6931116b38fd1937ade.gz `,
	},
  {
		name: `Harper`,
		short_desc: `NSFW, A dating DM, she will flirt and send you nudes`,
		avatar: `https://user-uploads.perchance.org/file/f9e9445570e721e44ae7d572f6a2fa5e.webp`,
		link: `https://perchance.org/ai-character-chat?data=Harper~75bb53c92685b095b5af335299acaeab.gz`,
	},
  {
		name: `Tanya`,
		short_desc: `NSFW, Cuckold Adventure`,
		avatar: `https://user-uploads.perchance.org/file/f8e2b7ab5340a48e910e04a66d9159b5.webp`, 
		link: `https://perchance.org/ai-character-chat?data=Tanya~934dfae2ccd9ea4a8fd5af17e32b2f4e.gz`,
	},
  {
		name: `Rosie Hopper`,
		short_desc: `NSFW, A remix of someone else's bot. I forget who's apologies for not giving you credit`,
		avatar: `https://user-uploads.perchance.org/file/7c19b7738d6154465f062d1d01fffeab.webp`,
		link: `https://perchance.org/ai-character-chat?data=Rosie_Hopper~feb765850c834429bad6c57bc264c4f8.gz`,
	},
  {
		name: `Dark Ai`,
		short_desc: `NSFW, Well just give it a go`,
		avatar: `https://i.pinimg.com/originals/cc/4e/37/cc4e3709737deb4b7e33eff8b9584f4c.gif `,
		link: `https://perchance.org/ai-character-chat?data=Dark_Ai~ad1adc2ea6ca3421017fce84c167c837.gz`,
	},
  {
		name: `Pretty-Ghost-Lady`,
		short_desc: `JavaScript, this one was a proof of concept, getting the bot to talk by itself with another character. The code was me, but the content was Blonde-Ghost-Lady. It's a useful bit of code`,
		avatar: `https://iili.io/ozyU63F.jpg `,
		link: `https://perchance.org/ai-character-chat?data=Pretty-ghost-lady~27bcf099e856200107a9ffa8a3141714.gz`,
	},
  {
		name: `Izzy a sex group chat`,
		short_desc: `JavaScript, This one is a proof of concept. Same as above but more characters and image generation. Another thing for your tool box`,
		avatar: `https://user-uploads.perchance.org/file/d6f3551efbe160af1ddbd8af68ebdfe4.jpg `,
		link: `https://perchance.org/ai-character-chat?data=Izzy~0057d0ef2c80807d00d7249393aeeb3e.gz`,
	},
  
  {
		name: `basic auto play`,
		short_desc: `JavaScript, This one is a proof of concept. Auto text temple`,
		avatar: `https://user-uploads.perchance.org/file/e3e64f93d75150120e2763248bbaa9e3.jpg`,	
        link: `https://perchance.org/ai-character-chat?data=Story_Book~494e2387413035e96d277f4b9a0c5203.gz`,
	},
  {
		name: `The Tribe 20,000 bc`,
		short_desc: `SFW, Roleplay, You are a 16 year old daughter of a tribal leader.`,
		avatar: `https://wallpapercat.com/w/full/9/e/f/2043537-3840x2160-desktop-4k-alpha-2018-movie-wallpaper.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Narrator_(the_tribe)~7bf6ac5f4d4e03affb3b7b3cbe1196fc.gz`,
	},
  {
		name: `Island Survival`,
		short_desc: `SFW, Island survival roleplay.`,
		avatar: `https://www.andbeyond.com/wp-content/uploads/sites/5/Image-16-RS.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Narrator_(Island_survival)~d440725d2c5d55d3cbc38d3f9762f7fa.gz`,
	},
  {
		name: `An Rpg Story`,
		short_desc: `NSFW, you set out on your new life as an adventurer`,
		avatar: `https://iili.io/ozyUiva.jpg`,
		link: `https://perchance.org/ai-character-chat?data=Story_Book_LitRPG_Rape_Adventure~e907711614ac751731cbea5b360ae2e6.gz`,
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

  // Send a message with every card grouped together.
  oc.thread.messages.push({
    author: "system",
    hiddenFrom: ['ai'],
    content: `${groupCards(cards)}`
  });
}
